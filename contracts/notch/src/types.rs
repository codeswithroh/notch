use soroban_sdk::{
    contracterror, contractevent, contracttype, Address, Bytes, BytesN, String, Vec,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NoMarket = 1,
    NoStall = 2,
    NoPurse = 3,
    BadName = 4,
    BadAmount = 5,
    BadTerms = 6,
    BadKey = 7,
    MarketFull = 8,
    NotEnoughCover = 9,
    WrongMarket = 10,
    TooEarly = 11,
    AlreadyClosed = 12,
    Overflow = 13,
    Insolvent = 14,
    NoCard = 15,
    BadTap = 16,
    KeyInUse = 17,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    MarketCount,
    StallCount,
    PurseCount,
    CardCount,
    Market(u32),
    Stall(u32),
    Purse(u32),
    Card(u32),
    /// Latest card issued to a key, by (market, key).
    CardOf(u32, BytesN<65>),
    /// Total paid so far, by (purse, stall).
    Paid(u32, u32),
}

/// Fixed when the market opens. Every purse's reserve is sized against them.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Terms {
    pub name: String,
    pub max_stalls: u32,
    /// Most that any one purse can spend at any one stall.
    pub stall_cap: i128,
    /// Seconds after a purse expires in which its notes still settle.
    pub grace: u64,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct NewStall {
    pub payout: Address,
    pub name: String,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct NewPurse {
    pub key: BytesN<65>,
    pub deposit: i128,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Market {
    pub operator: Address,
    pub token: Address,
    pub terms: Terms,
    pub cover_free: i128,
    pub cover_reserved: i128,
    pub stalls: Vec<u32>,
    /// Purses that are not closed yet.
    pub purses: Vec<u32>,
    /// Cards that are not closed yet.
    pub cards: Vec<u32>,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Stall {
    pub market: u32,
    pub payout: Address,
    pub name: String,
    pub earned: i128,
    /// Settled, but the token refused the transfer. See `collect`.
    pub owed: i128,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Purse {
    pub market: u32,
    pub key: BytesN<65>,
    pub funder: Address,
    pub deposit: i128,
    pub limit: i128,
    /// Stalls stop accepting notes offline at this time.
    pub expires: u64,
    /// Notes settle until this time.
    pub settle_by: u64,
    /// More than `deposit` means this purse double-spent.
    pub claimed: i128,
    pub deposit_left: i128,
    pub reserve_left: i128,
    pub closed: bool,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct PurseRow {
    pub id: u32,
    pub purse: Purse,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct StallRow {
    pub id: u32,
    pub stall: Stall,
}

/// "Purse `purse` has now spent `total` at stall `stall`."
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Note {
    pub purse: u32,
    pub stall: u32,
    pub total: i128,
    pub sig: BytesN<64>,
}

/// A FIDO security key. `start` is the counter it showed when it was issued.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct NewCard {
    pub key: BytesN<65>,
    /// WebAuthn credential id. Tills need it to address the card.
    pub credential: Bytes,
    pub start: u32,
    pub taps: u32,
    pub per_tap: i128,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Card {
    pub market: u32,
    pub key: BytesN<65>,
    pub credential: Bytes,
    pub funder: Address,
    pub start: u32,
    pub taps: u32,
    pub per_tap: i128,
    pub expires: u64,
    pub settle_by: u64,
    /// One bit for each settled count after `start`.
    pub used: u128,
    pub deposit_left: i128,
    pub closed: bool,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct CardRow {
    pub id: u32,
    pub card: Card,
}

/// "Card `card` pays `amount` to stall `stall`", as a WebAuthn assertion.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Tap {
    pub card: u32,
    pub stall: u32,
    pub amount: i128,
    pub auth_data: Bytes,
    pub client_data: Bytes,
    pub sig: BytesN<64>,
}

#[contractevent]
pub struct MarketCreated {
    #[topic]
    pub market: u32,
    pub operator: Address,
}

#[contractevent]
pub struct StallAdmitted {
    #[topic]
    pub market: u32,
    pub stall: u32,
}

#[contractevent]
pub struct PurseOpened {
    #[topic]
    pub market: u32,
    pub purse: u32,
    pub deposit: i128,
    pub reserve: i128,
}

#[contractevent]
pub struct Settled {
    #[topic]
    pub purse: u32,
    #[topic]
    pub stall: u32,
    pub amount: i128,
    pub total: i128,
}

/// A purse spent more than it held. Cover paid the stall.
#[contractevent]
pub struct Overspent {
    #[topic]
    pub market: u32,
    #[topic]
    pub purse: u32,
    pub covered: i128,
}

#[contractevent]
pub struct PayoutHeld {
    #[topic]
    pub stall: u32,
    pub owed: i128,
}

#[contractevent]
pub struct PurseClosed {
    #[topic]
    pub purse: u32,
    pub refund: i128,
    pub released: i128,
}

#[contractevent]
pub struct CardIssued {
    #[topic]
    pub market: u32,
    pub card: u32,
    pub deposit: i128,
}

#[contractevent]
pub struct TapSettled {
    #[topic]
    pub card: u32,
    #[topic]
    pub stall: u32,
    pub count: u32,
    pub amount: i128,
}

#[contractevent]
pub struct CardClosed {
    #[topic]
    pub card: u32,
    pub refund: i128,
}
