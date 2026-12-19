/**
 * Re-check the README's claims against Stellar testnet without trusting this
 * repo: `npm run verify`. Reads only, needs no keys.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { rpc } from '@stellar/stellar-sdk'
import demo from '../deployments/demo.json' with { type: 'json' }
import * as chain from '../src/core/chain.ts'
import { dollars } from '../src/core/money.ts'

const WASM = new URL('../target/wasm32v1-none/release/notch.wasm', import.meta.url)
const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')

function check(claim: string, ok: boolean) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${claim}`)
  if (!ok) process.exitCode = 1
}

const server = new rpc.Server(chain.deployment.rpc)
const [code, market, stalls, cheat, honest, card, txs] = await Promise.all([
  chain.retry(() => server.getContractWasmByContractId(chain.deployment.notch)),
  chain.readMarket(demo.market),
  chain.readStalls(demo.market),
  chain.readPurse(demo.cheatPurse),
  chain.readPurse(demo.honestPurse),
  chain.readCard(demo.card),
  Promise.all(
    Object.entries(demo.transactions).map(async ([name, hash]) => {
      const res = await chain.retry(() => fetch(`https://horizon-testnet.stellar.org/transactions/${hash}`))
      return { name, hash, ok: res.ok && ((await res.json()) as { successful: boolean }).successful }
    }),
  ),
])

const deployed = sha256(code)
console.log(`Contract ${chain.deployment.notch}`)
check(`runs the recorded code (sha256 ${deployed.slice(0, 16)}…)`, deployed === chain.deployment.wasmSha256)
if (existsSync(WASM)) check('matches the Wasm built on this machine', deployed === sha256(readFileSync(WASM)))
else console.log('     (run `stellar contract build` to compare it with your own build)')

console.log(`\nMarket ${demo.market}, recorded ${demo.ranAt}`)
for (const { name, hash, ok } of txs) check(`${name} succeeded: ${hash}`, ok)
for (const { id, stall } of stalls) {
  const owed = BigInt((demo.owed as Record<string, string>)[id] ?? '0')
  check(`${stall.name} was owed ${dollars(owed)} and was paid it`, stall.earned === owed && stall.owed === 0n)
}
check(`purse ${demo.cheatPurse} spent ${dollars(cheat.claimed)} of ${dollars(cheat.deposit)}`, cheat.claimed === cheat.deposit * 5n)
const covered = cheat.claimed - cheat.deposit
check(`cover paid the other ${dollars(covered)}`, cheat.reserve_left + covered === market.terms.stall_cap * BigInt(market.terms.max_stalls) - cheat.deposit)
check(`the honest purse still holds ${dollars(honest.deposit_left)}`, honest.deposit_left === honest.deposit - honest.claimed)
check(
  `card ${demo.card} used ${card.taps} of ${card.taps} taps and spent only its own deposit`,
  card.used === 2n ** BigInt(card.taps) - 1n && card.deposit_left >= 0n,
)
