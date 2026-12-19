#![no_std]
//! Notch: payments that are made with no network and settled on Stellar later.
//!
//! A shopper's phone signs a *note* while offline: "purse P has now spent a
//! total of T at stall S". Notes are cumulative, so the latest one replaces
//! every earlier one and replaying a note pays nothing.
//!
//! Nobody can see a double spend while offline, so the contract does not try to
//! prevent it. It makes sure a double spend is already paid for:
//!
//! ```text
//! limit    = min(market.stall_cap, purse.deposit)      most one stall may accept
//! reserve  = max(0, max_stalls * limit - deposit)      locked when the purse opens
//! ```
//!
//! The worst a purse can do is spend `limit` at every stall, and
//! `deposit + reserve` covers exactly that. A stall that checks the signature,
//! the limit and the expiry offline is therefore always paid in full.
//!
//! Phones can be copied, which is why they need cover. Security keys cannot, so
//! [`cards`] need none.

mod cards;
mod types;

#[cfg(test)]
mod test;

use soroban_sdk::{
    address_payload::AddressPayload, contract, contractimpl, token, Address, Bytes, Env, Map,
    String, Vec,
};

pub use types::*;

/// Domain tag. The contract id that follows it already commits to the network.
const NOTE_TAG: &[u8; 8] = b"NOTCH/v1";

/// Longest a purse can stay spendable, and longest settlement window after it.
const MAX_LIFETIME: u64 = 60 * 86_400;
const MAX_GRACE: u64 = 30 * 86_400;
const MAX_STALLS: u32 = 500;
const MAX_NAME: u32 = 32;
const MAX_PAGE: u32 = 50;

/// Ledgers close about every 5 seconds. Dividing by 4 keeps storage alive a
/// little longer than the purse needs instead of a little shorter.
const SECONDS_PER_LEDGER_FLOOR: u64 = 4;

#[contract]
pub struct Notch;

#[contractimpl]
impl Notch {
    // ---------------------------------------------------------------- operator

    /// Open a market with its first stalls and cover in one call. The operator
    /// decides who joins and funds the cover that makes offline sales safe.
    pub fn create_market(
        env: Env,
        operator: Address,
        token: Address,
        terms: Terms,
        stalls: Vec<NewStall>,
        cover: i128,
    ) -> Result<u32, Error> {
        operator.require_auth();
        check_name(&terms.name)?;
        if terms.max_stalls == 0
            || terms.max_stalls > MAX_STALLS
            || terms.grace == 0
            || terms.grace > MAX_GRACE
        {
            return Err(Error::BadTerms);
        }
        if terms.stall_cap <= 0 || cover < 0 {
            return Err(Error::BadAmount);
        }
        let id = next_id(&env, &DataKey::MarketCount);
        let mut market = Market {
            operator,
            token,
            terms,
            cover_free: cover,
            cover_reserved: 0,
            stalls: Vec::new(&env),
            purses: Vec::new(&env),
            cards: Vec::new(&env),
        };
        for stall in stalls.iter() {
            add_stall(&env, id, &mut market, stall)?;
        }
        save(&env, &DataKey::Market(id), &market);
        if cover > 0 {
            pull(&env, &market.token, &market.operator, cover);
        }
        MarketCreated {
            market: id,
            operator: market.operator,
        }
        .publish(&env);
        Ok(id)
    }

    /// Admit another stall, up to the market's fixed maximum.
    pub fn admit_stall(env: Env, market: u32, stall: NewStall) -> Result<u32, Error> {
        let mut m = load_market(&env, market)?;
        m.operator.require_auth();
        let id = add_stall(&env, market, &mut m, stall)?;
        save(&env, &DataKey::Market(market), &m);
        Ok(id)
    }

    /// Add cover. Anyone may top up a market's cover.
    pub fn fund_cover(env: Env, market: u32, from: Address, amount: i128) -> Result<(), Error> {
        from.require_auth();
        if amount <= 0 {
            return Err(Error::BadAmount);
        }
        let mut m = load_market(&env, market)?;
        pull(&env, &m.token, &from, amount);
        m.cover_free = add(m.cover_free, amount)?;
        save(&env, &DataKey::Market(market), &m);
        Ok(())
    }

    /// Take back cover that no open purse depends on.
    pub fn withdraw_cover(env: Env, market: u32, amount: i128) -> Result<(), Error> {
        let mut m = load_market(&env, market)?;
        m.operator.require_auth();
        if amount <= 0 {
            return Err(Error::BadAmount);
        }
        if amount > m.cover_free {
            return Err(Error::NotEnoughCover);
        }
        m.cover_free -= amount;
        save(&env, &DataKey::Market(market), &m);
        token::Client::new(&env, &m.token).transfer(
            &env.current_contract_address(),
            &m.operator,
            &amount,
        );
        Ok(())
    }

    /// Open purses for phones' P-256 keys. Shoppers need no Stellar account. The
    /// operator signs because the operator's cover is at risk.
    ///
    /// Terms never change after this call, so a till's saved copy of a purse
    /// cannot go stale.
    pub fn open_purses(
        env: Env,
        market: u32,
        funder: Address,
        purses: Vec<NewPurse>,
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
        for new in purses.iter() {
            if new.deposit <= 0 {
                return Err(Error::BadAmount);
            }
            // Uncompressed SEC1 points start with 0x04.
            if new.key.get(0) != Some(4) {
                return Err(Error::BadKey);
            }
            let limit = m.terms.stall_cap.min(new.deposit);
            let worst_case = limit
                .checked_mul(m.terms.max_stalls as i128)
                .ok_or(Error::Overflow)?;
            let reserve = (worst_case - new.deposit).max(0);
            if reserve > m.cover_free {
                return Err(Error::NotEnoughCover);
            }
            m.cover_free -= reserve;
            m.cover_reserved = add(m.cover_reserved, reserve)?;
            deposits = add(deposits, new.deposit)?;

            let id = next_id(&env, &DataKey::PurseCount);
            let key = DataKey::Purse(id);
            let purse = Purse {
                market,
                key: new.key,
                funder: funder.clone(),
                deposit: new.deposit,
                limit,
                expires,
                settle_by,
                claimed: 0,
                deposit_left: new.deposit,
                reserve_left: reserve,
                closed: false,
            };
            save(&env, &key, &purse);
            keep_until(&env, &key, settle_by);
            m.purses.push_back(id);
            ids.push_back(id);
            PurseOpened {
                market,
                purse: id,
                deposit: new.deposit,
                reserve,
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

    // -------------------------------------------------------------- settlement

    /// Settle offline notes. Anyone can call this for anyone's notes: the money
    /// only ever goes to the stall named inside the signature. One person with
    /// signal can settle for a whole market.
    ///
    /// Returns what each note paid. A note that is old, already settled or past
    /// its window pays 0. A forged signature aborts the call, so check notes
    /// locally before batching them.
    pub fn settle(env: Env, notes: Vec<Note>) -> Result<Vec<i128>, Error> {
        let mut results = Vec::new(&env);
        let mut due: Map<u32, i128> = Map::new(&env);
        let now = env.ledger().timestamp();

        for note in notes.iter() {
            let mut purse = load_purse(&env, note.purse)?;
            let stall = load_stall(&env, note.stall)?;
            if purse.market != stall.market {
                return Err(Error::WrongMarket);
            }
            let digest = env
                .crypto()
                .sha256(&note_message(&env, note.purse, note.stall, note.total));
            env.crypto()
                .secp256r1_verify(&purse.key, &digest, &note.sig);

            let paid_key = DataKey::Paid(note.purse, note.stall);
            let already: i128 = env.storage().persistent().get(&paid_key).unwrap_or(0);
            let total = note.total.min(purse.limit);
            if purse.closed || now > purse.settle_by || total <= already {
                results.push_back(0);
                continue;
            }

            let amount = total - already;
            let from_deposit = amount.min(purse.deposit_left);
            let from_cover = amount - from_deposit;
            purse.deposit_left -= from_deposit;
            purse.reserve_left -= from_cover;
            purse.claimed += amount;
            // Unreachable while the reserve rule in `open_purse` holds.
            if purse.reserve_left < 0 {
                return Err(Error::Insolvent);
            }
            save(&env, &DataKey::Purse(note.purse), &purse);
            save(&env, &paid_key, &total);
            keep_until(&env, &paid_key, purse.settle_by);

            if from_cover > 0 {
                let mut m = load_market(&env, purse.market)?;
                m.cover_reserved -= from_cover;
                save(&env, &DataKey::Market(purse.market), &m);
                Overspent {
                    market: purse.market,
                    purse: note.purse,
                    covered: from_cover,
                }
                .publish(&env);
            }
            due.set(note.stall, due.get(note.stall).unwrap_or(0) + amount);
            Settled {
                purse: note.purse,
                stall: note.stall,
                amount,
                total,
            }
            .publish(&env);
            results.push_back(amount);
        }

        for (id, amount) in due.iter() {
            pay_stall(&env, id, amount)?;
        }
        Ok(results)
    }

    /// Retry a payout that the token refused, for example because the stall had
    /// no trustline when its notes settled.
    pub fn collect(env: Env, stall: u32) -> Result<i128, Error> {
        pay_stall(&env, stall, 0)
    }

    /// After the settlement window, return the unspent deposit to whoever funded
    /// the purse and free the cover that backed it. Anyone can call this.
    pub fn close_purse(env: Env, purse: u32) -> Result<i128, Error> {
        let mut p = load_purse(&env, purse)?;
        if p.closed {
            return Err(Error::AlreadyClosed);
        }
        if env.ledger().timestamp() <= p.settle_by {
            return Err(Error::TooEarly);
        }
        let refund = p.deposit_left;
        let released = p.reserve_left;
        p.closed = true;
        p.deposit_left = 0;
        p.reserve_left = 0;
        save(&env, &DataKey::Purse(purse), &p);

        let mut m = load_market(&env, p.market)?;
        m.cover_reserved -= released;
        m.cover_free += released;
        if let Some(i) = m.purses.first_index_of(purse) {
            m.purses.remove(i);
        }
        save(&env, &DataKey::Market(p.market), &m);
        if refund > 0 {
            token::Client::new(&env, &m.token).transfer(
                &env.current_contract_address(),
                &p.funder,
                &refund,
            );
        }
        PurseClosed {
            purse,
            refund,
            released,
        }
        .publish(&env);
        Ok(refund)
    }

    // ------------------------------------------------------------------- views

    pub fn market(env: Env, id: u32) -> Result<Market, Error> {
        load_market(&env, id)
    }

    pub fn stall(env: Env, id: u32) -> Result<Stall, Error> {
        load_stall(&env, id)
    }

    pub fn purse(env: Env, id: u32) -> Result<Purse, Error> {
        load_purse(&env, id)
    }

    /// Total already paid to `stall` from `purse`.
    pub fn paid(env: Env, purse: u32, stall: u32) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::Paid(purse, stall))
            .unwrap_or(0)
    }

    /// Open purses a till saves before it goes offline, one page at a time.
    pub fn purses(env: Env, market: u32, start: u32, count: u32) -> Result<Vec<PurseRow>, Error> {
        let m = load_market(&env, market)?;
        let end = start
            .saturating_add(count.min(MAX_PAGE))
            .min(m.purses.len());
        let mut page = Vec::new(&env);
        for i in start..end {
            let id = m.purses.get_unchecked(i);
            page.push_back(PurseRow {
                id,
                purse: load_purse(&env, id)?,
            });
        }
        Ok(page)
    }

    /// Every stall in a market, for phones and tills to save.
    pub fn stalls(env: Env, market: u32) -> Result<Vec<StallRow>, Error> {
        let mut rows = Vec::new(&env);
        for id in load_market(&env, market)?.stalls.iter() {
            rows.push_back(StallRow {
                id,
                stall: load_stall(&env, id)?,
            });
        }
        Ok(rows)
    }

    /// The exact bytes a phone signs. Exposed so other clients can check theirs.
    pub fn message(env: Env, purse: u32, stall: u32, total: i128) -> Bytes {
        note_message(&env, purse, stall, total)
    }
}

// -------------------------------------------------------------------- helpers

/// tag (8) | contract id (32) | purse u32 | stall u32 | total i128, big endian.
fn note_message(env: &Env, purse: u32, stall: u32, total: i128) -> Bytes {
    let mut who = [0; 8];
    who[..4].copy_from_slice(&purse.to_be_bytes());
    who[4..].copy_from_slice(&stall.to_be_bytes());
    tagged(env, NOTE_TAG, &who, total)
}

/// tag (8) | contract id (32) | who | amount i128, big endian.
fn tagged(env: &Env, tag: &[u8; 8], who: &[u8], amount: i128) -> Bytes {
    let mut msg = Bytes::from_slice(env, tag);
    if let Some(AddressPayload::ContractIdHash(id)) = env.current_contract_address().to_payload() {
        msg.append(&id.into());
    }
    msg.extend_from_slice(who);
    msg.extend_from_array(&amount.to_be_bytes());
    msg
}

/// When notes stop settling for something that stalls accept until `expires`.
fn settle_window(env: &Env, market: &Market, expires: u64) -> Result<u64, Error> {
    let now = env.ledger().timestamp();
    if expires <= now || expires - now > MAX_LIFETIME {
        return Err(Error::BadTerms);
    }
    Ok(expires + market.terms.grace)
}

fn save_market_until(env: &Env, id: u32, market: &Market, settle_by: u64) {
    save(env, &DataKey::Market(id), market);
    keep_until(env, &DataKey::Market(id), settle_by);
    for stall in market.stalls.iter() {
        keep_until(env, &DataKey::Stall(stall), settle_by);
    }
}

/// Pay a stall everything it is owed plus `amount`. If the token refuses, the
/// money stays owed, so one broken account cannot block everyone else's batch.
fn pay_stall(env: &Env, id: u32, amount: i128) -> Result<i128, Error> {
    let mut stall = load_stall(env, id)?;
    let market = load_market(env, stall.market)?;
    let total = add(stall.owed, amount)?;
    stall.earned = add(stall.earned, amount)?;
    if total == 0 {
        return Ok(0);
    }
    let sent = token::Client::new(env, &market.token)
        .try_transfer(&env.current_contract_address(), &stall.payout, &total)
        .is_ok_and(|r| r.is_ok());
    stall.owed = if sent { 0 } else { total };
    save(env, &DataKey::Stall(id), &stall);
    if !sent {
        PayoutHeld {
            stall: id,
            owed: total,
        }
        .publish(env);
        return Ok(0);
    }
    Ok(total)
}

fn add_stall(env: &Env, market: u32, m: &mut Market, new: NewStall) -> Result<u32, Error> {
    check_name(&new.name)?;
    if m.stalls.len() >= m.terms.max_stalls {
        return Err(Error::MarketFull);
    }
    let id = next_id(env, &DataKey::StallCount);
    let key = DataKey::Stall(id);
    let stall = Stall {
        market,
        payout: new.payout,
        name: new.name,
        earned: 0,
        owed: 0,
    };
    save(env, &key, &stall);
    keep_until(
        env,
        &key,
        env.ledger().timestamp() + MAX_LIFETIME + MAX_GRACE,
    );
    m.stalls.push_back(id);
    StallAdmitted { market, stall: id }.publish(env);
    Ok(id)
}

fn pull(env: &Env, token: &Address, from: &Address, amount: i128) {
    token::Client::new(env, token).transfer(from, env.current_contract_address(), &amount);
}

fn add(a: i128, b: i128) -> Result<i128, Error> {
    a.checked_add(b).ok_or(Error::Overflow)
}

fn check_name(name: &String) -> Result<(), Error> {
    if name.is_empty() || name.len() > MAX_NAME {
        return Err(Error::BadName);
    }
    Ok(())
}

fn next_id(env: &Env, counter: &DataKey) -> u32 {
    let id: u32 = env.storage().instance().get(counter).unwrap_or(0) + 1;
    env.storage().instance().set(counter, &id);
    let max = env.storage().max_ttl();
    env.storage().instance().extend_ttl(max / 2, max);
    id
}

fn save<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(env: &Env, key: &DataKey, value: &V) {
    env.storage().persistent().set(key, value);
}

/// Keep an entry live until `time`, so settling never needs a restore first.
fn keep_until(env: &Env, key: &DataKey, time: u64) {
    let seconds = time.saturating_sub(env.ledger().timestamp());
    let ledgers = (seconds / SECONDS_PER_LEDGER_FLOOR) as u32;
    let ttl = ledgers.min(env.storage().max_ttl());
    env.storage().persistent().extend_ttl(key, ttl, ttl);
}

fn load_market(env: &Env, id: u32) -> Result<Market, Error> {
    env.storage()
        .persistent()
        .get(&DataKey::Market(id))
        .ok_or(Error::NoMarket)
}

fn load_stall(env: &Env, id: u32) -> Result<Stall, Error> {
    env.storage()
        .persistent()
        .get(&DataKey::Stall(id))
        .ok_or(Error::NoStall)
}

fn load_purse(env: &Env, id: u32) -> Result<Purse, Error> {
    env.storage()
        .persistent()
        .get(&DataKey::Purse(id))
        .ok_or(Error::NoPurse)
}
