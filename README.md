# Notch

Pay with no internet, using a phone or a tap card. The stall is paid on Stellar later, in full.

- **The card cannot be spent twice.** It is an ordinary FIDO2 security key. Its chip signs each sale with a counter that only goes up, so any stall can see that a card is used up, with no network and without having met the other stalls.
- **A phone can be copied, so it comes with cover.** If someone restores a backup and spends the same money again, every stall is still paid, from money the organiser locked beforehand.

Notch is for people who run markets where the network fails: aid programmes that hand out vouchers, festivals, co-ops, towns with regular outages. The organiser funds purses in digital dollars. Shoppers pay by showing a code or tapping a card. They never need a Stellar account, a wallet or a signal.

**Live:** https://notch-khaki-eight.vercel.app

![The dashboard of a finished market](public/books.png)

## How to run

Needs Node 22.12 or newer. No keys, accounts or environment variables.

```bash
npm install && npm run dev
```

Open http://localhost:5173. The card on the first page works at once: tap it five times. Then choose **Run a market on testnet** and press **Open a test market**. It creates real testnet accounts, a market, a purse and a card in about 30 seconds. Then:

1. Turn the network switch off and buy something by phone. Every request from the page is now blocked.
2. Press **Cheat** to restore the phone's morning backup, and spend the same money again at another stall. No stall can tell.
3. Choose **Pay by card** and buy four things at any stalls. The card has three taps. The fourth is refused, still with no network.
4. Turn the network on and press **Settle for every stall**. Follow the links to see both settlements on Stellar, or open the market's books.

The card on this page is simulated in software. If you have a FIDO2 security key, choose **Pay by card** and **Use my own security key** before you cut the network.

| Page | What it is for |
| --- | --- |
| `#/demo` | A whole market day on one page |
| `#/desk` | The organiser's dashboard: admit stalls, fund purses, issue cards, manage cover, export CSV |
| `#/market/1` | Any market's public books, read from the contract. No sign-in. |
| `#/purse`, `#/till`, `#/courier` | One role per phone |

Other commands:

| Command | What it does |
| --- | --- |
| `npm run verify` | Rechecks the records under "Proof on testnet". Sends nothing. |
| `npm run demo` | Runs a fresh market on testnet: five stalls, one honest shopper, one cheat and one card. About 40 seconds. |
| `npm test` | Tests the phone, the card, the till and the codes between them. |
| `cargo test` | Tests the contract. Rust installs itself from `rust-toolchain.toml`. |

To try it in real airplane mode, run `npm run build && npm run preview`, open the page once, then disconnect and reload.

## The problem

With no network, a till cannot know whether a purse was already spent at the next stall. A shopper can copy a phone, or restore a backup, and spend the same balance everywhere. Passing signed transactions around offline does not fix this, because the second one to arrive simply fails and that stall has given its goods away.

Notch answers this twice. The card stops it. For a phone, which nothing can stop, the stall never carries the loss.

## How it works

### Tap cards

Security keys have a signature counter to expose cloned keys at login. Notch uses it as money.

1. **Issue.** The desk sets up a key from its own stock, reads its counter, and deposits `taps × most per tap` in the contract.
2. **Tap offline.** The till asks the chip to sign "$4.50 to stall 3". The signature also covers the counter.
3. **Check offline.** The till accepts only if the signature is good, the amount is within the limit, and `start < counter ≤ start + taps`.
4. **Settle.** The contract makes the same checks and pays each counter value once.

The chip never signs two sales with the same counter. Each value is worth at most one tap, and all the taps are already deposited. So everything the card can ever sign is covered by its own deposit, and the organiser locks nothing extra.

This is a property that keys are certified for. FIDO's [security requirements](https://fidoalliance.org/specs/fido-security-requirements/fido-authenticator-security-requirements-v1.6-fd-20250312.pdf) (GaVR-2) say that a key which reports a counter must make it strictly higher in every signature. When a key is set up, the desk reads it twice. It refuses keys that do not count, skip counts, or sync between devices.

### Phone purses

1. **Open.** The organiser sets the most stalls a market will have and the most one purse can spend at one stall. These never change.
2. **Cover.** When a purse opens, the contract works out the worst possible cheat: the full limit at every stall. Whatever the deposit does not reach is locked from the organiser's cover. If there is not enough cover, the purse cannot open.
3. **Pay offline.** The phone signs a note: "purse 7 has now spent $14.50 in total at stall 3". The till checks the signature and the limit against the list it saved earlier.

```
limit   = min(most per stall, deposit)
reserve = max(0, most stalls × limit − deposit)
```

Example: 10 stalls, a $50 purse and $10 per stall. The worst cheat is $100, so $50 of cover is locked. With five stalls or fewer, no cover is needed. Unused cover is released when the purse closes.

Notes carry running totals, so sending the same one twice pays nothing, a lost note is replaced by the next one, and a hundred sales at a stall settle as one note.

### Settling

Any person with signal can send everyone's payments, up to 20 in a transaction. They cannot redirect the money, because each payment names its stall.

### Why Stellar

- Contracts verify P-256 signatures natively. That is the curve every phone browser can sign with, and the one security keys use. The contract checks the key's own WebAuthn signature, counter included, with no server in between.
- The deposit and the cover are ordinary Stellar assets, so a stall is paid in a dollar it can use.
- One transaction pays many stalls, so one person with signal is enough.

## Proof on testnet

| What | Where |
| --- | --- |
| Notch contract | [`CCVRTMDL565XKYZDOBLMYSLCJVBGTEJHGWWERXCXWQQZ2U3UFJYWSZDL`](https://stellar.expert/explorer/testnet/contract/CCVRTMDL565XKYZDOBLMYSLCJVBGTEJHGWWERXCXWQQZ2U3UFJYWSZDL) |
| Test dollar | [`CDGTVNZ4SIMTT7YRPFREHSY23LAQU6RVPZKEFCWBRXYIBVR7HWKEWA2R`](https://stellar.expert/explorer/testnet/contract/CDGTVNZ4SIMTT7YRPFREHSY23LAQU6RVPZKEFCWBRXYIBVR7HWKEWA2R) |
| Faucet | [`CAG75ZVMCYPBGVHYTPEEXXP7OHEXGEZ7AGXXWM7LOZQCO6T3HLBRUSDF`](https://stellar.expert/explorer/testnet/contract/CAG75ZVMCYPBGVHYTPEEXXP7OHEXGEZ7AGXXWM7LOZQCO6T3HLBRUSDF) |
| Market 1 opened with cover | [`2e38fac3…`](https://stellar.expert/explorer/testnet/tx/2e38fac35699b3d963566b67b4dd08152a24fac1b60aa3c4b925fecf143de461) |
| Two purses opened, cover locked | [`e6f3f89a…`](https://stellar.expert/explorer/testnet/tx/e6f3f89ac21d158916a13fde0ae43bcbb9c850b8622de1f150562a78b822b48b) |
| Card issued, no cover locked | [`14820fa1…`](https://stellar.expert/explorer/testnet/tx/14820fa1a670fd6ad8fcf83340c15ddf8017dab00567c2e8e3bad1bdf78ba358) |
| Phones settled. Purse 2 held $20 and spent $100. All five stalls paid. | [`872c1c71…`](https://stellar.expert/explorer/testnet/tx/872c1c71addf6e304234d174bdd55c72f8576bc6d50ceeed2438a0eaa0bbcc23) |
| Card settled. Four taps at four stalls, all from its own deposit. | [`f9de3e66…`](https://stellar.expert/explorer/testnet/tx/f9de3e668fa309687ee18805e24631bf5f1f9a9811729d7c7da7396623438cca) |
| A card signed by Chromium's virtual FIDO2 key, settled from the courier page | [`ad8b68f1…`](https://stellar.expert/explorer/testnet/tx/ad8b68f1d5754c5f581b80cab60ad4e4dad00297089134169456e2fbe26a26e2) |

`npm run verify` rechecks the records in `deployments/demo.json` (all but the last row) and the deployed code against testnet. `npm run demo` runs a new day, then shows that replayed payments pay nothing and an altered one is refused.

Both claims have a property test in [`test.rs`](contracts/notch/src/test.rs). They open markets with random terms, let shoppers do anything, and check that every payment a till would accept is paid in full: [`a_stall_that_checks_offline_is_always_paid`](contracts/notch/src/test.rs) for phones, and [`a_stall_that_reads_the_count_offline_is_always_paid`](contracts/notch/src/test.rs) for cards, with zero cover.

## What is real and what is not

| Part | State |
| --- | --- |
| Contract, signatures, settlement, cover | Real, on testnet |
| Card on the one-page market and in `npm run demo` | Simulated. It signs the same bytes with the same counter, but in software, so it proves the flow and not the chip. |
| Cards set up with **Use my own security key**, or on the Desk page | Real WebAuthn. Tested with Chromium's virtual FIDO2 key, not yet with a physical one. |
| Offline payments | Real. The app opens and trades with no server running. |
| Codes between devices | Real. On the one-page market, each code is drawn as an image and decoded from its pixels. The separate pages use the camera, or a pasted code. |
| Money | A test dollar anyone can mint from the faucet |
| Accounts on the one-page market | Created in your browser for the demo and kept in its storage. Play money only. |
| Phone-to-phone camera scanning | Built, but tested only with pasted codes so far, not between two physical phones |
| Refunds after a market ends | Tested in the contract. The dashboard button has not been pressed on testnet, because the wait is seven days after expiry. |
| Mainnet, audit, real users | None yet |

## Limits

**Cards**

- **They are as good as the chip.** A fake or broken key that repeats a counter could cheat a stall, though never take more than its own deposit. The desk must issue keys from stock it trusts. The app does not check the maker's certificate yet.
- **The shopper has no screen.** They trust the till to ask for the right amount. The limit per tap caps the damage.
- **A lost card is lost money,** up to what is left on it. There is no PIN.
- **Some keys share one counter between all their accounts.** Logging in with such a key also uses up taps, so a card should be only a card.
- **A tap that fails halfway is used up.** Its money goes back to the organiser when the card closes.
- **The till needs the number written on the card.** Offering a key several cards at once made Chromium use two counts per tap, so it is asked about one at a time.

**Phones**

- **A shopper and a stall can collude** to take cover. The most they can take is the amount locked for that purse, which the organiser sees before opening it. This is why the organiser admits stalls and funds purses.
- **Cover ties up money.** Cards need none. For phones, big limits across many stalls need a lot of it. The slider on the home page shows how much.
- **A phone that loses its history cannot pay a stall it already paid.** It will not sign for totals it does not remember, so a dishonest till cannot inflate them.

**Both**

- **The desk's key is kept in its browser.** That suits play money. A real desk needs a proper wallet or a shared account.
- **A stall is one till.** A second till at the same stall could accept the same payment twice. Admit it as a second stall.
- **A stall must settle in time**, within the grace period after the purse or card expires (seven days in the app).
- **Tills rely on their own clock** to refuse expired purses and cards.
- **A purse or card opened after a till last updated its list is refused** until that till has signal again.
- **Markets hold up to a few thousand purses and cards**, because the list is one stored entry.

## What already exists

Offline payment is an old goal, and others are working on it, including on Stellar. From their public repositories, as of December 2026:

| Project | What it does | When someone spends twice |
| --- | --- | --- |
| [Lastmile](https://github.com/lastmile-protocol/lastmile-contracts) (Stellar) | Offline vouchers by QR, NFC and SMS, with a bond that is slashed | Its README is open that late payees may not be paid in full |
| [Sozu Offline](https://github.com/Sozu-Capital/sozu-offline) (Stellar) | Signed cheques over a Bluetooth mesh | The second cheque fails on chain |
| [StellarMesh](https://github.com/devOgazi/stellar-mesh-relay) (Stellar) | Relays signed transactions over SMS and Bluetooth | The second transaction fails on chain |
| [Snappy](https://arxiv.org/abs/2001.01278) (Ethereum, research) | Collateral that pays merchants in full | Covered, but merchants must be online to approve |

Two things are different here. The till knows offline that it will be paid in full, not just probably. And the card needs no collateral, because an off-the-shelf security key's counter does the work. We searched for another project that uses the counter this way and did not find one.

Demand is documented. In a [December 2026 survey of 25 central banks](https://www.gi-de.com/en/about-us/press/press-releases/new-omfif-g-d-report-why-digital-payments-need-a-strong-public-foundation), 92% said offline payments are unavailable in their country or exist only in limited or proprietary form. We have not interviewed organisers yet. That is the next step.

## Code

| Path | Contents |
| --- | --- |
| `contracts/notch` | The contract: markets, cover, purses, settlement |
| `contracts/faucet` | Mints the test dollar |
| `src/core` | Phone, till, notes and codes. No React, and only `chain.ts` touches the network. |
| `src/pages`, `src/ui` | The web app |
| `scripts` | Deploy, demo and verify |

Built with Stellar CLI 30.0.1, soroban-sdk 30.1.0 and stellar-sdk 17.5.0.

MIT licensed.
