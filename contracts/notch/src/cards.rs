//! Tap cards: FIDO security keys that pay with no phone, no network and no cover.
//!
//! A security key signs with a private key that cannot leave its chip, and every
//! signature carries a counter that the chip only ever raises. A card is issued
//! with a starting count, a number of taps and a most-per-tap:
//!
//! ```text
//! deposit = taps * per_tap
//! valid   = start < count <= start + taps
//! ```
//!
//! Each count in that window can be signed once, and each is worth at most
//! `per_tap`, so everything the card can ever sign is already deposited. A till
//! reads the count offline and needs to know nothing about other stalls.
//!
//! The signed sale names only the stall and the amount, so a reader need not know
//! which card it is about to meet. The key that signed it says which card paid. That
//! is why a key can back only one open card in a market at a time.
//!
//! This rests on the chip. The desk must only issue cards it trusts. If a fake
//! one signs two sales with the same count, only the first to settle is paid.

use soroban_sdk::{contractimpl, token, Address, Bytes, BytesN, Env, Map, Vec};

use crate::*;

const TAP_TAG: &[u8; 8] = b"NOTCH/c1";

/// `used` is a u128 with one bit per tap.
const MAX_TAPS: u32 = 128;
const MAX_CREDENTIAL: u32 = 255;

/// WebAuthn fixes the order and spacing of these fields.
const CLIENT_DATA_START: &[u8; 36] = b"{\"type\":\"webauthn.get\",\"challenge\":\"";
/// rpIdHash (32) | flags (1) | counter (4)
const FLAGS_AT: u32 = 32;
const COUNT_AT: u32 = 33;
const USER_PRESENT: u8 = 1;

#[contractimpl]
impl Notch {
    /// Issue cards, depositing everything they can ever spend.
    pub fn issue_cards(
        env: Env,
        market: u32,
        funder: Address,
        cards: Vec<NewCard>,
        expires: u64,
    ) -> Result<Vec<u32>, Error> {
        let mut m = load_market(&env, market)?;
        m.operator.require_auth();
        if funder != m.operator {
            funder.require_auth();
        }
        let settle_by = settle_window(&env, &m, expires)?;
        let mut ids = Vec::new(&env);
        let mut deposits = 0;
        for new in cards.iter() {
            if new.per_tap <= 0 {
                return Err(Error::BadAmount);
            }
            if new.taps == 0 || new.taps > MAX_TAPS || new.start.checked_add(new.taps).is_none() {
                return Err(Error::BadTerms);
            }
            if new.key.get(0) != Some(4) || new.credential.len() > MAX_CREDENTIAL {
                return Err(Error::BadKey);
            }
            let in_use = DataKey::CardOf(market, new.key.clone());
            let previous: Option<u32> = env.storage().persistent().get(&in_use);
            if let Some(previous) = previous {
                if !load_card(&env, previous)?.closed {
                    return Err(Error::KeyInUse);
                }
            }
            let deposit = new
                .per_tap
                .checked_mul(new.taps as i128)
                .ok_or(Error::Overflow)?;
            deposits = add(deposits, deposit)?;
            let id = next_id(&env, &DataKey::CardCount);
            let key = DataKey::Card(id);
            let card = Card {
                market,
                key: new.key,
                credential: new.credential,
                funder: funder.clone(),
                start: new.start,
                taps: new.taps,
                per_tap: new.per_tap,
                expires,
                settle_by,
                used: 0,
                deposit_left: deposit,
                closed: false,
            };
            save(&env, &key, &card);
            keep_until(&env, &key, settle_by);
            save(&env, &in_use, &id);
            keep_until(&env, &in_use, settle_by);
            m.cards.push_back(id);
            ids.push_back(id);
            CardIssued {
                market,
                card: id,
                deposit,
            }
            .publish(&env);
        }
        if deposits == 0 {
            return Err(Error::BadAmount);
        }
        save_market_until(&env, market, &m, settle_by);
        pull(&env, &m.token, &funder, deposits);
        Ok(ids)
    }

    /// Settle taps. Like `settle`, anyone can send anyone's, and one that was
    /// already settled, or is outside the card's window, pays 0.
    pub fn settle_taps(env: Env, taps: Vec<Tap>) -> Result<Vec<i128>, Error> {
        let mut results = Vec::new(&env);
        let mut due: Map<u32, i128> = Map::new(&env);
        let now = env.ledger().timestamp();
        for tap in taps.iter() {
            let mut card = load_card(&env, tap.card)?;
            if card.market != load_stall(&env, tap.stall)?.market {
                return Err(Error::WrongMarket);
            }
            let count = verify_tap(&env, &card.key, &tap)?;
            let bit = match count.checked_sub(card.start) {
                Some(n) if n >= 1 && n <= card.taps => 1u128 << (n - 1),
                _ => 0,
            };
            if bit == 0
                || card.used & bit != 0
                || card.closed
                || now > card.settle_by
                || tap.amount <= 0
            {
                results.push_back(0);
                continue;
            }
            let amount = tap.amount.min(card.per_tap);
            card.used |= bit;
            card.deposit_left -= amount;
            save(&env, &DataKey::Card(tap.card), &card);
            due.set(tap.stall, due.get(tap.stall).unwrap_or(0) + amount);
            TapSettled {
                card: tap.card,
                stall: tap.stall,
                count,
                amount,
            }
            .publish(&env);
            results.push_back(amount);
        }
        for (id, amount) in due.iter() {
            pay_stall(&env, id, amount)?;
        }
        Ok(results)
    }

    /// After the settlement window, return what the card did not spend.
    pub fn close_card(env: Env, card: u32) -> Result<i128, Error> {
        let mut c = load_card(&env, card)?;
        if c.closed {
            return Err(Error::AlreadyClosed);
        }
        if env.ledger().timestamp() <= c.settle_by {
            return Err(Error::TooEarly);
        }
        let refund = c.deposit_left;
        c.closed = true;
        c.deposit_left = 0;
        save(&env, &DataKey::Card(card), &c);
        let mut m = load_market(&env, c.market)?;
        if let Some(i) = m.cards.first_index_of(card) {
            m.cards.remove(i);
        }
        save(&env, &DataKey::Market(c.market), &m);
        if refund > 0 {
            token::Client::new(&env, &m.token).transfer(
                &env.current_contract_address(),
                &c.funder,
                &refund,
            );
        }
        CardClosed { card, refund }.publish(&env);
        Ok(refund)
    }

    pub fn card(env: Env, id: u32) -> Result<Card, Error> {
        load_card(&env, id)
    }

    /// Open cards a till saves before it goes offline, one page at a time.
    pub fn cards(env: Env, market: u32, start: u32, count: u32) -> Result<Vec<CardRow>, Error> {
        let m = load_market(&env, market)?;
        let end = start.saturating_add(count.min(MAX_PAGE)).min(m.cards.len());
        let mut page = Vec::new(&env);
        for i in start..end {
            let id = m.cards.get_unchecked(i);
            page.push_back(CardRow {
                id,
                card: load_card(&env, id)?,
            });
        }
        Ok(page)
    }

    /// The challenge a till sends to the card for one sale.
    pub fn challenge(env: Env, stall: u32, amount: i128) -> BytesN<32> {
        tap_challenge(&env, stall, amount)
    }
}

/// sha256(tag | contract id | stall u32 | amount i128), big endian.
fn tap_challenge(env: &Env, stall: u32, amount: i128) -> BytesN<32> {
    env.crypto()
        .sha256(&tagged(env, TAP_TAG, &stall.to_be_bytes(), amount))
        .to_bytes()
}

/// Check a WebAuthn assertion over this sale and return the chip's counter.
fn verify_tap(env: &Env, key: &BytesN<65>, tap: &Tap) -> Result<u32, Error> {
    let auth = &tap.auth_data;
    let mut expected = Bytes::from_slice(env, CLIENT_DATA_START);
    let challenge = tap_challenge(env, tap.stall, tap.amount).to_array();
    expected.extend_from_array(&base64url(&challenge));
    expected.push_back(b'"');
    if auth.len() < COUNT_AT + 4
        || auth.get_unchecked(FLAGS_AT) & USER_PRESENT == 0
        || tap.client_data.len() < expected.len()
        || tap.client_data.slice(..expected.len()) != expected
    {
        return Err(Error::BadTap);
    }
    let mut signed = auth.clone();
    signed.append(&env.crypto().sha256(&tap.client_data).to_bytes().into());
    env.crypto()
        .secp256r1_verify(key, &env.crypto().sha256(&signed), &tap.sig);
    Ok((0..4).fold(0, |n, i| n << 8 | auth.get_unchecked(COUNT_AT + i) as u32))
}

/// 32 bytes are always 43 characters without padding.
fn base64url(bytes: &[u8; 32]) -> [u8; 43] {
    const ABC: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = [0; 43];
    for (i, c) in out.iter_mut().enumerate() {
        let bit = i * 6;
        let pair = (bytes[bit / 8] as usize) << 8 | *bytes.get(bit / 8 + 1).unwrap_or(&0) as usize;
        *c = ABC[pair >> (10 - bit % 8) & 63];
    }
    out
}

fn load_card(env: &Env, id: u32) -> Result<Card, Error> {
    env.storage()
        .persistent()
        .get(&DataKey::Card(id))
        .ok_or(Error::NoCard)
}
