extern crate std;

use super::*;
use p256::ecdsa::{signature::hazmat::PrehashSigner, Signature, SigningKey};
use proptest::prelude::*;
use soroban_sdk::BytesN;
use soroban_sdk::{
    testutils::{Address as _, IssuerFlags, Ledger},
    token::{StellarAssetClient, TokenClient},
    vec,
};
use std::vec::Vec as StdVec;

const UNIT: i128 = 10_000_000;
const DAY: u64 = 86_400;
const START: u64 = 1_800_000_000;

/// A shopper's phone. `sign` has no conscience: it signs any total asked for,
/// which is how the tests play an attacker with a hacked phone.
struct Phone {
    key: SigningKey,
}

impl Phone {
    fn new(seed: u8) -> Self {
        Phone {
            key: SigningKey::from_slice(&[seed; 32]).unwrap(),
        }
    }

    fn public(&self, env: &Env) -> BytesN<65> {
        let point = self.key.verifying_key().to_encoded_point(false);
        BytesN::from_array(env, point.as_bytes().try_into().unwrap())
    }

    fn sign(&self, w: &World, purse: u32, stall: u32, total: i128) -> Note {
        let msg = w.notch.message(&purse, &stall, &total);
        let digest = w.env.crypto().sha256(&msg).to_array();
        let sig: Signature = self.key.sign_prehash(&digest).unwrap();
        let sig = sig.normalize_s().unwrap_or(sig);
        Note {
            purse,
            stall,
            total,
            sig: BytesN::from_array(&w.env, &sig.to_bytes().into()),
        }
    }
}

fn terms(env: &Env, name: &str, max_stalls: u32, stall_cap: i128, grace: u64) -> Terms {
    Terms {
        name: String::from_str(env, name),
        max_stalls,
        stall_cap,
        grace,
    }
}

fn stall(env: &Env) -> NewStall {
    NewStall {
        payout: Address::generate(env),
        name: String::from_str(env, "Stall"),
    }
}

struct World {
    env: Env,
    notch: NotchClient<'static>,
    token: TokenClient<'static>,
    asset: StellarAssetClient<'static>,
    operator: Address,
    market: u32,
    stalls: StdVec<u32>,
}

impl World {
    fn new(max_stalls: u32, cap: i128, cover: i128) -> Self {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(START);
        let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
        sac.issuer().set_flag(IssuerFlags::RevocableFlag);
        let asset = StellarAssetClient::new(&env, &sac.address());
        let token = TokenClient::new(&env, &sac.address());
        let notch = NotchClient::new(&env, &env.register(Notch, ()));
        let operator = Address::generate(&env);
        asset.mint(&operator, &(1_000_000 * UNIT));
        let mut new = Vec::new(&env);
        for _ in 0..max_stalls {
            new.push_back(stall(&env));
        }
        let terms = terms(&env, "Harbour market", max_stalls, cap, 7 * DAY);
        let market = notch.create_market(&operator, &token.address, &terms, &new, &cover);
        let stalls = notch.market(&market).stalls.iter().collect();
        World {
            env,
            notch,
            token,
            asset,
            operator,
            market,
            stalls,
        }
    }

    fn open(&self, phone: &Phone, deposit: i128) -> u32 {
        self.try_open(phone.public(&self.env), deposit, START + 10 * DAY)
            .unwrap()
    }

    fn try_open(&self, key: BytesN<65>, deposit: i128, expires: u64) -> Result<u32, Error> {
        let purses = vec![&self.env, NewPurse { key, deposit }];
        match self
            .notch
            .try_open_purses(&self.market, &self.operator, &purses, &expires)
        {
            Ok(ids) => Ok(ids.unwrap().get_unchecked(0)),
            Err(e) => Err(e.unwrap()),
        }
    }

    fn earned(&self, stall: u32) -> i128 {
        self.token.balance(&self.notch.stall(&stall).payout)
    }

    /// Every token the contract holds is accounted for, with none to spare.
    fn assert_books_balance(&self, purses: &[u32]) {
        let m = self.notch.market(&self.market);
        let mut held = m.cover_free;
        let mut reserved = 0;
        for id in purses {
            let p = self.notch.purse(id);
            assert!(p.deposit_left >= 0 && p.reserve_left >= 0);
            held += p.deposit_left + p.reserve_left;
            reserved += p.reserve_left;
        }
        for id in &self.stalls {
            held += self.notch.stall(id).owed;
        }
        assert_eq!(reserved, m.cover_reserved);
        assert_eq!(held, self.token.balance(&self.notch.address));
    }
}

#[test]
fn an_offline_day_settles_in_one_call() {
    let w = World::new(3, 20 * UNIT, 100 * UNIT);
    let phone = Phone::new(1);
    let purse = w.open(&phone, 30 * UNIT);
    let (a, b) = (w.stalls[0], w.stalls[1]);

    let paid = w.notch.settle(&vec![
        &w.env,
        phone.sign(&w, purse, a, 5 * UNIT),
        phone.sign(&w, purse, a, 9 * UNIT),
        phone.sign(&w, purse, b, 12 * UNIT),
    ]);

    assert_eq!(paid, vec![&w.env, 5 * UNIT, 4 * UNIT, 12 * UNIT]);
    assert_eq!(w.earned(a), 9 * UNIT);
    assert_eq!(w.earned(b), 12 * UNIT);
    assert_eq!(w.notch.purse(&purse).claimed, 21 * UNIT);
    w.assert_books_balance(&[purse]);
}

#[test]
fn replayed_and_older_notes_pay_nothing() {
    let w = World::new(2, 20 * UNIT, 100 * UNIT);
    let phone = Phone::new(1);
    let purse = w.open(&phone, 20 * UNIT);
    let old = phone.sign(&w, purse, w.stalls[0], 3 * UNIT);
    let new = phone.sign(&w, purse, w.stalls[0], 8 * UNIT);

    assert_eq!(
        w.notch.settle(&vec![&w.env, new.clone()]),
        vec![&w.env, 8 * UNIT]
    );
    assert_eq!(w.notch.settle(&vec![&w.env, new, old]), vec![&w.env, 0, 0]);
    assert_eq!(w.earned(w.stalls[0]), 8 * UNIT);
}

#[test]
fn a_double_spend_at_every_stall_still_pays_every_stall() {
    let w = World::new(5, 20 * UNIT, 80 * UNIT);
    let phone = Phone::new(1);
    let purse = w.open(&phone, 20 * UNIT);
    // All the cover is committed to this one purse: the exact worst case.
    assert_eq!(w.notch.market(&w.market).cover_free, 0);

    let mut notes = Vec::new(&w.env);
    for stall in &w.stalls {
        notes.push_back(phone.sign(&w, purse, *stall, 20 * UNIT));
    }
    w.notch.settle(&notes);

    for stall in &w.stalls {
        assert_eq!(w.earned(*stall), 20 * UNIT);
    }
    let p = w.notch.purse(&purse);
    assert_eq!(
        (p.claimed, p.deposit_left, p.reserve_left),
        (100 * UNIT, 0, 0)
    );
    w.assert_books_balance(&[purse]);
}

#[test]
fn a_purse_cannot_open_without_enough_cover() {
    let w = World::new(5, 20 * UNIT, 80 * UNIT - 1);
    let key = Phone::new(1).public(&w.env);
    assert_eq!(
        w.try_open(key, 20 * UNIT, START + DAY),
        Err(Error::NotEnoughCover)
    );
}

#[test]
fn one_signature_opens_many_purses() {
    let w = World::new(2, 20 * UNIT, 100 * UNIT);
    let phones: StdVec<Phone> = (1..6).map(Phone::new).collect();
    let mut new = Vec::new(&w.env);
    for phone in &phones {
        new.push_back(NewPurse {
            key: phone.public(&w.env),
            deposit: 20 * UNIT,
        });
    }
    let ids: StdVec<u32> = w
        .notch
        .open_purses(&w.market, &w.operator, &new, &(START + DAY))
        .iter()
        .collect();
    assert_eq!(ids.len(), 5);
    assert_eq!(w.notch.purses(&w.market, &1, &3).len(), 3);
    assert_eq!(w.notch.stalls(&w.market).len(), 2);
    w.assert_books_balance(&ids);
    // The sixth would need cover the market does not have.
    let key = Phone::new(9).public(&w.env);
    assert_eq!(
        w.try_open(key, 20 * UNIT, START + DAY),
        Err(Error::NotEnoughCover)
    );
}

#[test]
fn the_operator_cannot_withdraw_reserved_cover() {
    let w = World::new(5, 20 * UNIT, 100 * UNIT);
    w.open(&Phone::new(1), 20 * UNIT);
    assert_eq!(
        w.notch.try_withdraw_cover(&w.market, &(20 * UNIT + 1)),
        Err(Ok(Error::NotEnoughCover))
    );
    w.notch.withdraw_cover(&w.market, &(20 * UNIT));
    assert_eq!(w.notch.market(&w.market).cover_free, 0);
}

#[test]
fn a_note_above_the_limit_pays_only_the_limit() {
    let w = World::new(3, 10 * UNIT, 100 * UNIT);
    let phone = Phone::new(1);
    let purse = w.open(&phone, 30 * UNIT);
    let paid = w
        .notch
        .settle(&vec![&w.env, phone.sign(&w, purse, w.stalls[0], 29 * UNIT)]);
    assert_eq!(paid, vec![&w.env, 10 * UNIT]);
}

#[test]
fn forged_altered_and_misdirected_notes_are_refused() {
    let w = World::new(2, 20 * UNIT, 100 * UNIT);
    let phone = Phone::new(1);
    let purse = w.open(&phone, 20 * UNIT);
    let good = phone.sign(&w, purse, w.stalls[0], 5 * UNIT);

    let forged = Phone::new(2).sign(&w, purse, w.stalls[0], 5 * UNIT);
    let altered = Note {
        total: 6 * UNIT,
        ..good.clone()
    };
    let misdirected = Note {
        stall: w.stalls[1],
        ..good
    };
    for bad in [forged, altered, misdirected] {
        assert!(w.notch.try_settle(&vec![&w.env, bad]).is_err());
    }
}

#[test]
fn a_note_for_another_deployment_is_refused() {
    let here = World::new(1, 20 * UNIT, 0);
    let phone = Phone::new(1);
    let purse = here.open(&phone, 20 * UNIT);

    let msg = {
        let mut other = [7u8; 64];
        other[..8].copy_from_slice(NOTE_TAG);
        other[40..44].copy_from_slice(&purse.to_be_bytes());
        other[44..48].copy_from_slice(&here.stalls[0].to_be_bytes());
        other[48..].copy_from_slice(&UNIT.to_be_bytes());
        Bytes::from_array(&here.env, &other)
    };
    assert_eq!(
        msg.len(),
        here.notch.message(&purse, &here.stalls[0], &UNIT).len()
    );
    let sig: Signature = phone
        .key
        .sign_prehash(&here.env.crypto().sha256(&msg).to_array())
        .unwrap();
    let sig = sig.normalize_s().unwrap_or(sig);
    let note = Note {
        purse,
        stall: here.stalls[0],
        total: UNIT,
        sig: BytesN::from_array(&here.env, &sig.to_bytes().into()),
    };
    assert!(here.notch.try_settle(&vec![&here.env, note]).is_err());
}

#[test]
fn a_purse_cannot_pay_a_stall_in_another_market() {
    let w = World::new(1, 20 * UNIT, 0);
    let phone = Phone::new(1);
    let purse = w.open(&phone, 5 * UNIT);
    let terms = terms(&w.env, "Other", 1, UNIT, DAY);
    let none = Vec::new(&w.env);
    let other = w
        .notch
        .create_market(&w.operator, &w.token.address, &terms, &none, &0);
    let stall = w.notch.admit_stall(&other, &stall(&w.env));
    assert_eq!(
        w.notch
            .try_settle(&vec![&w.env, phone.sign(&w, purse, stall, UNIT)]),
        Err(Ok(Error::WrongMarket))
    );
}

#[test]
fn notes_settle_through_the_window_and_then_the_rest_is_refunded() {
    let w = World::new(3, 20 * UNIT, 100 * UNIT);
    let phone = Phone::new(1);
    let purse = w.open(&phone, 20 * UNIT);
    let settle_by = w.notch.purse(&purse).settle_by;
    assert_eq!(settle_by, START + 17 * DAY);

    w.env.ledger().set_timestamp(settle_by);
    assert_eq!(w.notch.try_close_purse(&purse), Err(Ok(Error::TooEarly)));
    let late = phone.sign(&w, purse, w.stalls[0], 5 * UNIT);
    assert_eq!(w.notch.settle(&vec![&w.env, late]), vec![&w.env, 5 * UNIT]);

    w.env.ledger().set_timestamp(settle_by + 1);
    let too_late = phone.sign(&w, purse, w.stalls[0], 6 * UNIT);
    assert_eq!(w.notch.settle(&vec![&w.env, too_late]), vec![&w.env, 0]);
    let before = w.token.balance(&w.operator);
    assert_eq!(w.notch.close_purse(&purse), 15 * UNIT);
    assert_eq!(w.token.balance(&w.operator), before + 15 * UNIT);
    assert_eq!(w.notch.market(&w.market).cover_free, 100 * UNIT);
    assert_eq!(
        w.notch.try_close_purse(&purse),
        Err(Ok(Error::AlreadyClosed))
    );
    assert_eq!(w.notch.purses(&w.market, &0, &50).len(), 0);
    w.assert_books_balance(&[purse]);
}

#[test]
fn one_frozen_stall_does_not_block_the_batch() {
    let w = World::new(2, 20 * UNIT, 100 * UNIT);
    let phone = Phone::new(1);
    let purse = w.open(&phone, 20 * UNIT);
    let frozen = w.notch.stall(&w.stalls[0]).payout;
    w.asset.set_authorized(&frozen, &false);

    w.notch.settle(&vec![
        &w.env,
        phone.sign(&w, purse, w.stalls[0], 5 * UNIT),
        phone.sign(&w, purse, w.stalls[1], 6 * UNIT),
    ]);
    assert_eq!(w.earned(w.stalls[1]), 6 * UNIT);
    assert_eq!(w.notch.stall(&w.stalls[0]).owed, 5 * UNIT);
    w.assert_books_balance(&[purse]);

    w.asset.set_authorized(&frozen, &true);
    assert_eq!(w.notch.collect(&w.stalls[0]), 5 * UNIT);
    assert_eq!(w.earned(w.stalls[0]), 5 * UNIT);
    assert_eq!(w.notch.collect(&w.stalls[0]), 0);
}

#[test]
fn only_the_operator_can_put_cover_at_risk() {
    let w = World::new(2, 20 * UNIT, 100 * UNIT);
    let stranger = Address::generate(&w.env);
    w.asset.mint(&stranger, &(50 * UNIT));
    w.env.set_auths(&[]);
    let new = NewPurse {
        key: Phone::new(1).public(&w.env),
        deposit: UNIT,
    };
    let new = vec![&w.env, new];
    let by_auth = |e: soroban_sdk::InvokeError| e == soroban_sdk::InvokeError::Abort;
    let open = w
        .notch
        .try_open_purses(&w.market, &stranger, &new, &(START + DAY));
    assert!(open.is_err_and(|e| by_auth(e.unwrap_err())));
    let withdraw = w.notch.try_withdraw_cover(&w.market, &UNIT);
    assert!(withdraw.is_err_and(|e| by_auth(e.unwrap_err())));
    let admit = w.notch.try_admit_stall(&w.market, &stall(&w.env));
    assert!(admit.is_err_and(|e| by_auth(e.unwrap_err())));
}

#[test]
fn bad_terms_are_refused() {
    let w = World::new(1, 20 * UNIT, 0);
    let none = Vec::new(&w.env);
    let create = |name: &str, stalls: u32, cap: i128, grace: u64| {
        let terms = terms(&w.env, name, stalls, cap, grace);
        w.notch
            .try_create_market(&w.operator, &w.token.address, &terms, &none, &0)
            .err()
    };
    assert_eq!(create("M", 0, UNIT, DAY), Some(Ok(Error::BadTerms)));
    assert_eq!(create("M", 501, UNIT, DAY), Some(Ok(Error::BadTerms)));
    assert_eq!(create("M", 1, 0, DAY), Some(Ok(Error::BadAmount)));
    assert_eq!(create("M", 1, UNIT, 31 * DAY), Some(Ok(Error::BadTerms)));
    assert_eq!(create("", 1, UNIT, DAY), Some(Ok(Error::BadName)));

    let key = Phone::new(1).public(&w.env);
    let open = |deposit: i128, expires: u64| w.try_open(key.clone(), deposit, expires);
    assert_eq!(open(0, START + DAY), Err(Error::BadAmount));
    assert_eq!(open(UNIT, START), Err(Error::BadTerms));
    assert_eq!(open(UNIT, START + 61 * DAY), Err(Error::BadTerms));
    let zeros = BytesN::from_array(&w.env, &[0; 65]);
    assert_eq!(w.try_open(zeros, UNIT, START + DAY), Err(Error::BadKey));
    assert_eq!(
        w.notch.try_admit_stall(&w.market, &stall(&w.env)),
        Err(Ok(Error::MarketFull))
    );
}

/// A FIDO security key. Its count goes up with every signature and nothing
/// outside the chip can lower it. `forge` breaks that rule on purpose.
struct Key {
    phone: Phone,
    count: u32,
}

impl Key {
    fn new(seed: u8, count: u32) -> Self {
        Key {
            phone: Phone::new(seed),
            count,
        }
    }

    fn tap(&mut self, w: &World, card: u32, stall: u32, amount: i128) -> Tap {
        self.count += 1;
        self.forge(w, card, stall, amount, self.count)
    }

    fn forge(&self, w: &World, card: u32, stall: u32, amount: i128, count: u32) -> Tap {
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
        let challenge = w.notch.challenge(&stall, &amount).to_array();
        let client_data = std::format!(
            r#"{{"type":"webauthn.get","challenge":"{}","origin":"https://notch.test","crossOrigin":false}}"#,
            URL_SAFE_NO_PAD.encode(challenge)
        );
        let client_data = Bytes::from_slice(&w.env, client_data.as_bytes());
        let mut auth_data = Bytes::from_array(&w.env, &[7; 32]);
        auth_data.push_back(1);
        auth_data.extend_from_array(&count.to_be_bytes());
        let sig = self.sign(w, &auth_data, &client_data);
        Tap {
            card,
            stall,
            amount,
            auth_data,
            client_data,
            sig,
        }
    }

    fn sign(&self, w: &World, auth_data: &Bytes, client_data: &Bytes) -> BytesN<64> {
        let mut signed = auth_data.clone();
        signed.append(&w.env.crypto().sha256(client_data).to_bytes().into());
        let digest = w.env.crypto().sha256(&signed).to_array();
        let sig: Signature = self.phone.key.sign_prehash(&digest).unwrap();
        let sig = sig.normalize_s().unwrap_or(sig);
        BytesN::from_array(&w.env, &sig.to_bytes().into())
    }
}

impl World {
    fn issue(&self, key: &Key, taps: u32, per_tap: i128) -> u32 {
        self.try_issue(key, taps, per_tap).unwrap()
    }

    fn try_issue(&self, key: &Key, taps: u32, per_tap: i128) -> Result<u32, Error> {
        let card = NewCard {
            key: key.phone.public(&self.env),
            credential: Bytes::from_array(&self.env, &[9; 48]),
            start: key.count,
            taps,
            per_tap,
        };
        match self.notch.try_issue_cards(
            &self.market,
            &self.operator,
            &vec![&self.env, card],
            &(self.env.ledger().timestamp() + 10 * DAY),
        ) {
            Ok(ids) => Ok(ids.unwrap().get_unchecked(0)),
            Err(e) => Err(e.unwrap()),
        }
    }
}

#[test]
fn a_card_pays_several_stalls_with_no_cover_at_all() {
    let w = World::new(3, 20 * UNIT, 0);
    let mut key = Key::new(1, 41);
    let card = w.issue(&key, 4, 5 * UNIT);
    let taps = vec![
        &w.env,
        key.tap(&w, card, w.stalls[0], 5 * UNIT),
        key.tap(&w, card, w.stalls[1], 2 * UNIT),
        key.tap(&w, card, w.stalls[2], 3 * UNIT),
    ];

    assert_eq!(
        w.notch.settle_taps(&taps),
        vec![&w.env, 5 * UNIT, 2 * UNIT, 3 * UNIT]
    );
    assert_eq!(w.notch.settle_taps(&taps), vec![&w.env, 0, 0, 0]);
    assert_eq!(w.earned(w.stalls[1]), 2 * UNIT);
    assert_eq!(w.notch.card(&card).deposit_left, 10 * UNIT);
}

#[test]
fn a_tap_outside_the_cards_window_pays_nothing() {
    let w = World::new(2, 20 * UNIT, 0);
    let key = Key::new(1, 10);
    let card = w.issue(&key, 3, 5 * UNIT);
    for (count, pays) in [(0, 0), (10, 0), (11, 5), (13, 5), (14, 0), (u32::MAX, 0)] {
        let tap = key.forge(&w, card, w.stalls[0], 5 * UNIT, count);
        assert_eq!(
            w.notch.settle_taps(&vec![&w.env, tap]),
            vec![&w.env, pays * UNIT],
            "count {count}"
        );
    }
}

#[test]
fn a_fake_card_that_repeats_a_count_cannot_take_more_than_it_deposited() {
    let w = World::new(3, 20 * UNIT, 50 * UNIT);
    let key = Key::new(1, 0);
    let card = w.issue(&key, 1, 5 * UNIT);
    let taps = Vec::from_iter(
        &w.env,
        w.stalls
            .iter()
            .map(|s| key.forge(&w, card, *s, 5 * UNIT, 1)),
    );
    assert_eq!(w.notch.settle_taps(&taps), vec![&w.env, 5 * UNIT, 0, 0]);
    assert_eq!(w.notch.market(&w.market).cover_free, 50 * UNIT);
}

#[test]
fn altered_taps_are_refused() {
    let w = World::new(2, 20 * UNIT, 0);
    let mut key = Key::new(1, 0);
    let card = w.issue(&key, 4, 5 * UNIT);
    let good = key.tap(&w, card, w.stalls[0], 2 * UNIT);
    let refused = |tap: Tap| {
        assert!(w.notch.try_settle_taps(&vec![&w.env, tap]).is_err());
    };

    refused(Tap {
        amount: 5 * UNIT,
        ..good.clone()
    });
    refused(Tap {
        stall: w.stalls[1],
        ..good.clone()
    });
    // Winding the count back changes the signed bytes.
    let mut auth_data = good.auth_data.clone();
    auth_data.set(36, 2);
    refused(Tap {
        auth_data,
        ..good.clone()
    });
    // Signed, but nobody touched the card.
    let mut auth_data = good.auth_data.clone();
    auth_data.set(32, 0);
    let sig = key.sign(&w, &auth_data, &good.client_data);
    refused(Tap {
        auth_data,
        sig,
        ..good.clone()
    });
    refused(Tap {
        auth_data: Bytes::new(&w.env),
        ..good.clone()
    });
    refused(Key::new(2, 0).tap(&w, card, w.stalls[0], 2 * UNIT));

    assert_eq!(
        w.notch.settle_taps(&vec![&w.env, good]),
        vec![&w.env, 2 * UNIT]
    );
}

#[test]
fn a_tap_above_the_limit_pays_only_the_limit() {
    let w = World::new(1, 20 * UNIT, 0);
    let mut key = Key::new(1, 0);
    let card = w.issue(&key, 2, 5 * UNIT);
    let taps = vec![
        &w.env,
        key.tap(&w, card, w.stalls[0], 900 * UNIT),
        key.tap(&w, card, w.stalls[0], -UNIT),
    ];
    assert_eq!(w.notch.settle_taps(&taps), vec![&w.env, 5 * UNIT, 0]);
}

#[test]
fn a_card_refunds_what_it_did_not_spend() {
    let w = World::new(1, 20 * UNIT, 0);
    let mut key = Key::new(1, 0);
    let card = w.issue(&key, 4, 5 * UNIT);
    let tap = key.tap(&w, card, w.stalls[0], 3 * UNIT);
    let late = key.tap(&w, card, w.stalls[0], 3 * UNIT);
    w.notch.settle_taps(&vec![&w.env, tap]);
    assert_eq!(w.notch.try_close_card(&card), Err(Ok(Error::TooEarly)));

    w.env.ledger().set_timestamp(START + 18 * DAY);
    assert_eq!(w.notch.close_card(&card), 17 * UNIT);
    assert_eq!(w.notch.settle_taps(&vec![&w.env, late]), vec![&w.env, 0]);
    assert_eq!(w.notch.try_close_card(&card), Err(Ok(Error::AlreadyClosed)));
    assert_eq!(w.token.balance(&w.notch.address), 0);
    assert!(w.notch.market(&w.market).cards.is_empty());
    // A closed card's key can be used again.
    w.issue(&key, 1, UNIT);
}

#[test]
fn bad_cards_are_refused() {
    let w = World::new(1, 20 * UNIT, 0);
    let key = Key::new(1, 0);
    assert_eq!(w.try_issue(&key, 0, UNIT), Err(Error::BadTerms));
    assert_eq!(w.try_issue(&key, 129, UNIT), Err(Error::BadTerms));
    assert_eq!(w.try_issue(&key, 1, 0), Err(Error::BadAmount));
    assert_eq!(
        w.try_issue(&Key::new(1, u32::MAX), 1, UNIT),
        Err(Error::BadTerms)
    );
    // All 128 bits of `used` work.
    let card = w.issue(&key, 128, 1);
    // Two open cards for one key could both be charged for one tap.
    assert_eq!(w.try_issue(&key, 1, 1), Err(Error::KeyInUse));
    let last = key.forge(&w, card, w.stalls[0], 1, 128);
    assert_eq!(w.notch.settle_taps(&vec![&w.env, last]), vec![&w.env, 1]);
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 48, ..ProptestConfig::default() })]

    /// The promise. Phones sign whatever they like, in any order, settled in
    /// any batches. Each stall applies only the offline checks. Every stall
    /// still ends with exactly the largest total it accepted from each purse.
    #[test]
    fn a_stall_that_checks_offline_is_always_paid(
        max_stalls in 1u32..6,
        cap in 1i128..50,
        deposits in prop::collection::vec(1i128..100, 1..4),
        spends in prop::collection::vec((0usize..4, 0usize..6, 1i128..120), 1..24),
        batch in 1usize..9,
    ) {
        let cover: i128 = deposits
            .iter()
            .map(|d| (cap.min(*d) * max_stalls as i128 - d).max(0))
            .sum();
        let w = World::new(max_stalls, cap, cover);
        let phones: StdVec<Phone> = (0..deposits.len()).map(|i| Phone::new(i as u8 + 1)).collect();
        let purses: StdVec<u32> = phones.iter().zip(&deposits).map(|(p, d)| w.open(p, *d)).collect();
        prop_assert_eq!(w.notch.market(&w.market).cover_free, 0);

        let mut accepted = std::collections::BTreeMap::new();
        let mut notes = StdVec::new();
        for (p, s, total) in spends {
            let (p, s) = (p % purses.len(), s % w.stalls.len());
            if total > cap.min(deposits[p]) {
                continue; // The till refuses this offline.
            }
            let best = accepted.entry((p, s)).or_insert(0);
            *best = total.max(*best);
            notes.push(phones[p].sign(&w, purses[p], w.stalls[s], total));
        }
        for chunk in notes.chunks(batch) {
            w.notch.settle(&Vec::from_slice(&w.env, chunk));
            w.assert_books_balance(&purses);
        }
        for (s, stall) in w.stalls.iter().enumerate() {
            let owed: i128 = accepted.iter().filter(|((_, x), _)| *x == s).map(|(_, v)| *v).sum();
            prop_assert_eq!(w.earned(*stall), owed);
        }
    }
    /// The same promise for cards, with no cover in the market. A holder taps
    /// any stalls in any order for any amounts. Tills check only the count and
    /// the amount, and every accepted tap is paid in full.
    #[test]
    fn a_stall_that_reads_the_count_offline_is_always_paid(
        start in 0u32..1000,
        max_taps in 1u32..10,
        per_tap in 1i128..50,
        sales in prop::collection::vec((0usize..4, 1i128..60), 1..16),
        batch in 1usize..6,
    ) {
        let w = World::new(4, 20, 0);
        let mut key = Key::new(1, start);
        let card = w.issue(&key, max_taps, per_tap);
        let mut owed = [0i128; 4];
        let mut taps = StdVec::new();
        for (s, amount) in sales {
            let tap = key.tap(&w, card, w.stalls[s], amount);
            if key.count <= start + max_taps && amount <= per_tap {
                owed[s] += amount;
                taps.push(tap);
            }
        }
        taps.reverse();
        for chunk in taps.chunks(batch) {
            w.notch.settle_taps(&Vec::from_slice(&w.env, chunk));
        }
        for (s, stall) in w.stalls.iter().enumerate() {
            prop_assert_eq!(w.earned(*stall), owed[s]);
        }
        prop_assert_eq!(w.notch.card(&card).deposit_left, w.token.balance(&w.notch.address));
    }
}
