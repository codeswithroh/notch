#![no_std]
//! Testnet only. Hands out test dollars so anyone can try Notch without hunting
//! for a token. The contract is the admin of a Stellar Asset Contract.

use soroban_sdk::{contract, contractimpl, token::StellarAssetClient, Address, Env, Symbol};

const DRIP: i128 = 10_000_000_000; // 1,000 with 7 decimals

#[contract]
pub struct Faucet;

#[contractimpl]
impl Faucet {
    pub fn __constructor(env: Env, asset: Address) {
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "asset"), &asset);
    }

    /// Open the trustline and mint 1,000 test dollars in one call. Creating a
    /// trustline from a contract needs Protocol 26 (CAP-73).
    pub fn drip(env: Env, to: Address) -> i128 {
        to.require_auth();
        let asset: Address = env
            .storage()
            .instance()
            .get(&Symbol::new(&env, "asset"))
            .unwrap();
        let client = StellarAssetClient::new(&env, &asset);
        client.trust(&to);
        client.mint(&to, &DRIP);
        let max = env.storage().max_ttl();
        env.storage().instance().extend_ttl(max / 2, max);
        DRIP
    }
}
