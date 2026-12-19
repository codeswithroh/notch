/**
 * One market day on Stellar testnet, start to finish: `npm run demo`.
 *
 * Sales happen while network access is switched off for this process. One
 * shopper is honest. The other restores a backup of their phone before every
 * purchase and spends the same $20 at all five stalls. A third pays with a tap
 * card, which a stall can check without any cover. This script stands in for the
 * card's chip in software.
 */
import { writeFileSync } from 'node:fs'
import { pack } from '../src/core/bytes.ts'
import { decode, encode } from '../src/core/code.ts'
import * as chain from '../src/core/chain.ts'
import { dollars, UNIT } from '../src/core/money.ts'
import { createKey, type Note, noteMessage, signNote } from '../src/core/note.ts'
import { balance, newPhone, pay, type Phone } from '../src/core/phone.ts'
import { challengeFor, practiceCard, readTap } from '../src/core/card.ts'
import { accept, acceptTap, mergeNotes, newTill, takings, tapsUsed, type Till, TillRefused, unsettled, unsettledTaps } from '../src/core/till.ts'

const usd = (n: number) => BigInt(Math.round(n * 100)) * (UNIT / 100n)
const now = () => Math.floor(Date.now() / 1000)
const say = (line = '') => console.log(line)
const link = (hash: string | null) => `    ${hash ? chain.explorer('tx', hash) : 'no transaction needed'}`

function check(claim: string, ok: boolean) {
  say(`  ${ok ? 'ok  ' : 'FAIL'} ${claim}`)
  if (!ok) process.exitCode = 1
}

const unBig = (v: unknown) => JSON.parse(pack(v))
const realFetch = globalThis.fetch
let blocked = 0
function network(on: boolean) {
  globalThis.fetch = on
    ? realFetch
    : () => {
        blocked++
        throw new Error('The network is off')
      }
}

const NAMES = ['Amina bread', 'Tariq fruit', 'Leila fish', 'Omar tea', 'Nour medicine']

say('MORNING, online')
const [operator, courier, ...owners] = await Promise.all([0, 1, ...NAMES].map(() => chain.newFundedAccount()))
const market = await chain.createMarket(
  operator!,
  { name: 'Harbour market', max_stalls: NAMES.length, stall_cap: usd(20), grace: 7n * 86_400n },
  owners.map((o, i) => ({ payout: o.publicKey(), name: NAMES[i]! })),
  usd(160),
)
say(`  Market ${market.result} opens with 5 stalls and $160 of cover`)
say(link(market.hash))

const [honest, cheat] = await Promise.all([createKey(), createKey()])
const expires = now() + 86_400
const opened = await chain.openPurses(
  operator!,
  market.result,
  [honest, cheat].map((k) => ({ key: k!.publicKey, deposit: usd(20) })),
  expires,
)
const [honestId, cheatId] = opened.result as [number, number]
say(`  Purses ${honestId} and ${cheatId} open with $20 each. Neither shopper has a Stellar account`)
say(link(opened.hash))

const chip = await createKey()
const state = { count: 7 }
const reader = practiceCard(chip.pair.privateKey, state, (n) => (state.count = n))
const issued = await chain.issueCards(
  operator!,
  market.result,
  [{ key: chip.publicKey, credential: new Uint8Array(48).fill(1), start: state.count, taps: 4, perTap: usd(5) }],
  expires,
)
const cardId = issued.result[0]!
say(`  Card ${cardId} is issued with 4 taps of up to $5`)
say(link(issued.hash))

const [stalls, snapshot, before] = await Promise.all([
  chain.readStalls(market.result),
  chain.takeSnapshot(market.result, now()),
  chain.readMarket(market.result),
])
check('all $160 of cover is reserved for the two phones, and the card needs none', before.cover_free === 0n && before.cover_reserved === usd(160))
const onChain = await chain.readMessage(honestId, stalls[0]!.id, usd(4.5))
const local = noteMessage(chain.CONTRACT, { purse: honestId, stall: stalls[0]!.id, total: usd(4.5) })
check('phone and contract agree on the bytes to sign', Buffer.from(onChain).equals(Buffer.from(local)))
const [theirs, ours] = await Promise.all([chain.readChallenge(stalls[0]!.id, usd(5)), challengeFor(chain.CONTRACT, stalls[0]!.id, usd(5))])
check('till and contract agree on what a card signs', Buffer.from(theirs).equals(Buffer.from(ours)))

// ------------------------------------------------------------------- offline
say('\nMIDDAY, the network is off')
network(false)
const tills: Till[] = stalls.map((s) => newTill(s.id, snapshot))
const purse = (id: number) => ({ id, deposit: usd(20), limit: usd(20), expires })

async function buy(phone: Phone, key: CryptoKey, at: number, amount: bigint): Promise<Phone> {
  // Both directions go through the same strings the QR codes carry.
  const asked = decode(encode({ kind: 'request', request: { stall: tills[at]!.stall, amount } }))
  if (asked?.kind !== 'request') throw new Error('unreadable request')
  const paid = pay(phone, asked.request, now())
  const shown = decode(encode({ kind: 'notes', notes: [await signNote(chain.CONTRACT, key, paid.note)] }))
  if (shown?.kind !== 'notes') throw new Error('unreadable note')
  tills[at] = await accept(tills[at]!, chain.CONTRACT, shown.notes[0]!, amount, now())
  return paid.phone
}

let phone = newPhone(purse(honestId), stalls.map((s) => ({ id: s.id, name: s.stall.name })))
phone = await buy(phone, honest!.pair.privateKey, 0, usd(4.5))
phone = await buy(phone, honest!.pair.privateKey, 1, usd(3.25))
phone = await buy(phone, honest!.pair.privateKey, 0, usd(2))
say(`  The honest shopper makes 3 purchases and has ${dollars(balance(phone))} left`)

const backup = newPhone(purse(cheatId), phone.stalls)
for (const i of tills.keys()) await buy(backup, cheat!.pair.privateKey, i, usd(20))
say('  The other restores a backup each time and spends the same $20 at all 5 stalls')
check('no till could tell, so all of them handed over goods', tills.every((t) => takings(t) >= usd(20)))

const saved = snapshot.cards[0]!
async function tap(at: number, amount: bigint): Promise<number> {
  const sale = await readTap(reader, chain.CONTRACT, saved, tills[at]!.stall, amount)
  tills[at] = await acceptTap(tills[at]!, chain.CONTRACT, sale, now())
  return tapsUsed(saved, sale)
}
await tap(0, usd(5))
await tap(1, usd(4))
await tap(2, usd(2.5))
check('the fourth stall has never met the others, and sees this is tap 4 of 4', (await tap(3, usd(5))) === 4)
const empty = await tap(4, usd(1)).then(() => '', (e: TillRefused) => e.reason)
check('the fifth stall refuses a fifth tap, with no network', empty === 'card-empty')
check('no network request was attempted', blocked === 0)
network(true)

// ------------------------------------------------------------------- evening
say('\nEVENING, one phone finds signal')
const notes: Note[] = mergeNotes(...tills.map(unsettled))
const settled = await chain.settle(courier!, notes)
say(`  A courier settles ${notes.length} notes for all 5 stalls in one transaction`)
say(link(settled.hash))
const taps = tills.flatMap(unsettledTaps)
const settledTaps = await chain.settleTaps(courier!, taps)
say(`  And ${taps.length} card taps in another`)
say(link(settledTaps.hash))

const [paid, after, cheatPurse, honestPurse, card] = await Promise.all([
  chain.readStalls(market.result),
  chain.readMarket(market.result),
  chain.readPurse(cheatId),
  chain.readPurse(honestId),
  chain.readCard(cardId),
])
for (const [i, s] of paid.entries()) check(`${s.stall.name} was owed ${dollars(takings(tills[i]!))} and got ${dollars(s.stall.earned)}`, s.stall.earned === takings(tills[i]!) && s.stall.owed === 0n)
check(`the cheat is on record: ${dollars(cheatPurse.claimed)} spent from a $20 purse`, cheatPurse.claimed === usd(100))
check(`cover paid the ${dollars(usd(160) - after.cover_reserved)} difference`, after.cover_reserved === usd(80))
check('the card paid $16.50 of its $20 and never touched cover', card.deposit_left === usd(3.5))
check('the honest shopper still has $10.25', honestPurse.deposit_left === usd(10.25))

const again = await chain.settle(courier!, notes)
check('settling the same notes again pays nothing', again.result.every((x) => x === 0n) && again.hash === null)

const tapAgain = await chain.settleTaps(courier!, taps)
check('settling the same taps again pays nothing', tapAgain.result.every((x) => x === 0n) && tapAgain.hash === null)

const forged = { ...notes[0]!, total: notes[0]!.total + 1n }
const refused = await chain.settle(courier!, [forged]).then(() => false, () => true)
check('an altered note is refused', refused)

writeFileSync(
  new URL('../deployments/demo.json', import.meta.url),
  `${JSON.stringify(
    {
      ranAt: new Date().toISOString(),
      contract: chain.deployment.notch,
      market: market.result,
      honestPurse: honestId,
      cheatPurse: cheatId,
      card: cardId,
      owed: Object.fromEntries(tills.map((t) => [t.stall, takings(t).toString()])),
      transactions: { createMarket: market.hash, openPurses: opened.hash, issueCards: issued.hash, settle: settled.hash, settleTaps: settledTaps.hash },
    },
    null,
    2,
  )}\n`,
)
// Testnet drops events after some days, so the app ships this market's history.
const activity = await chain.readActivity(market.result, await chain.readBooks(market.result))
writeFileSync(new URL('../deployments/demo-activity.json', import.meta.url), `${JSON.stringify(unBig(activity), null, 1)}\n`)
say(process.exitCode ? '\nSomething failed. See FAIL above.' : '\nEvery stall was paid in full. Saved to deployments/demo.json.')
