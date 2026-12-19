# Notch

Offline payments settled on Stellar testnet. See README.md for the design and its limits.

## How to run

```bash
npm install && npm run dev
```

Serves http://localhost:5173. Needs Node 22.12+. No keys or environment variables.

## Check it

```bash
npm run verify      # rechecks the README's testnet records, sends nothing
npm test            # phone, card, till and codes
npm run typecheck
cargo test          # contract, including the property tests for the main claims
npm run demo        # optional: a fresh market on testnet, about 40 seconds
```

`npm run verify` compares the contract on testnet with the hash in `deployments/testnet.json`. If you have run `stellar contract build`, it also compares your local build.

## Rules

- The signed bytes are defined twice: `note_message` in `contracts/notch/src/lib.rs` and `noteMessage` in `src/core/note.ts`. Change both or neither.
- The same goes for what a card signs: `tap_challenge` in `contracts/notch/src/cards.rs` and `challengeFor` in `src/core/card.ts`.
- Every check in `src/core/till.ts` mirrors a rule in `settle` or `settle_taps`. A till must never accept a payment the contract would not pay in full.
- Ask a security key about one credential at a time. A list makes browsers burn extra counts.
- The terms of a purse or card never change after it opens. Tills rely on saved copies.
- Only `src/core/chain.ts` may use the network.
- After a redeploy with `scripts/deploy.sh`, run `npm run demo` to refresh `deployments/demo.json` and `demo-activity.json`.
