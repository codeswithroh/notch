/** Everything that needs a network: reading and writing the Notch contract. */
import { Keypair, rpc, scValToNative, StrKey, xdr } from '@stellar/stellar-sdk'
import { basicNodeSigner, Client, Spec, type AssembledTransaction } from '@stellar/stellar-sdk/contract'
import deployment from '../../deployments/testnet.json' with { type: 'json' }
import type { Bytes } from './bytes.ts'
import { type SavedCard, type Tap, verifyTap } from './card.ts'
import { type Note, verifyNote } from './note.ts'
import specs from './spec.json' with { type: 'json' }
import type { Snapshot } from './till.ts'

export { deployment }
export const CONTRACT: Bytes = new Uint8Array(StrKey.decodeContract(deployment.notch))
export const explorer = (kind: 'tx' | 'contract' | 'account', id: string) =>
  `https://stellar.expert/explorer/testnet/${kind}/${id}`

export interface Terms {
  name: string
  max_stalls: number
  stall_cap: bigint
  grace: bigint
}

export interface Market {
  operator: string
  token: string
  terms: Terms
  cover_free: bigint
  cover_reserved: bigint
  stalls: number[]
  purses: number[]
  cards: number[]
}

export interface Stall {
  market: number
  payout: string
  name: string
  earned: bigint
  owed: bigint
}

export interface Purse {
  market: number
  key: Uint8Array
  funder: string
  deposit: bigint
  limit: bigint
  expires: bigint
  settle_by: bigint
  claimed: bigint
  deposit_left: bigint
  reserve_left: bigint
  closed: boolean
}

export interface Card {
  market: number
  key: Uint8Array
  credential: Uint8Array
  funder: string
  start: number
  taps: number
  per_tap: bigint
  expires: bigint
  settle_by: bigint
  used: bigint
  deposit_left: bigint
  closed: boolean
}

export interface Sent<T> {
  result: T
  /** Null when the call would change nothing, so nothing was sent. */
  hash: string | null
}

type Method = (args: Record<string, unknown>, options?: { timeoutInSeconds?: number }) => Promise<AssembledTransaction<unknown>>

/** The SDK reports a contract error by its doc comment. Ours have none, so report the number. */
function numberErrors(spec: Spec): Spec {
  const cases = spec.errorCases().map((c) => ({ ...c, value: c.value, doc: `Error(Contract, #${c.value})` }))
  spec.errorCases = () => cases as unknown as ReturnType<Spec['errorCases']>
  return spec
}

const specFor = { notch: numberErrors(new Spec(specs.notch)), faucet: new Spec(specs.faucet), token: undefined }

function method(contract: 'notch' | 'faucet', name: string, signer?: Keypair): Method {
  const client = new Client(specFor[contract], {
    contractId: deployment[contract],
    rpcUrl: deployment.rpc,
    networkPassphrase: deployment.passphrase,
    ...(signer && { publicKey: signer.publicKey(), ...basicNodeSigner(signer, deployment.passphrase) }),
  })
  return (client as unknown as Record<string, Method>)[name]!
}

/** Contract results arrive as { value } or { error }. */
function unwrap<T>(result: unknown): T {
  if (result && typeof result === 'object') {
    if ('isErr' in result && (result as { isErr(): boolean }).isErr())
      throw new Error((result as unknown as { unwrapErr(): { message: string } }).unwrapErr().message)
    if ('unwrap' in result) return (result as { unwrap(): T }).unwrap()
  }
  return result as T
}

/** The public testnet server drops a request now and then. Only for calls that change nothing. */
export async function retry<T>(call: () => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      return await call()
    } catch (e) {
      if (tries === 3 || (typeof navigator !== 'undefined' && navigator.onLine === false) || !/fetch|network error|timeout/i.test(String(e))) throw e
      await new Promise((r) => setTimeout(r, tries * 700))
    }
  }
}

async function read<T>(name: string, args: Record<string, unknown>): Promise<T> {
  return unwrap<T>((await retry(() => method('notch', name)(args))).result)
}

/**
 * Ids are handed out in order, so two people opening something in the same
 * ledger can clash and one transaction fails. A failed transaction changes
 * nothing, so it is safe to build it again. One that timed out might still
 * land, so that is never resent.
 */
async function send<T>(contract: 'notch' | 'faucet', name: string, signer: Keypair, args: Record<string, unknown>): Promise<Sent<T>> {
  for (let tries = 1; ; tries++) {
    const tx = await method(contract, name, signer)(args)
    const preview = unwrap<T>(tx.result) // A contract error stops here, before any fee.
    if (tx.isReadCall) return { result: preview, hash: null }
    const sent = await tx.signAndSend()
    const status = sent.getTransactionResponse?.status
    if (status === 'SUCCESS') return { result: unwrap<T>(sent.result), hash: sent.sendTransactionResponse!.hash }
    if (status !== 'FAILED' || tries === 4) throw new Error('Stellar did not accept this. Wait a few seconds and try again.')
    await new Promise((r) => setTimeout(r, Math.random() * 4000))
  }
}

// ---------------------------------------------------------------- accounts

/** Create a testnet account with play XLM for fees. */
export async function fund(address: string): Promise<void> {
  const res = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(address)}`)
  if (!res.ok && res.status !== 400) throw new Error(`Friendbot said ${res.status}`)
}

/** 1,000 test dollars, opening the trustline in the same call. */
export const drip = (to: Keypair) => send<bigint>('faucet', 'drip', to, { to: to.publicKey() })

export async function newFundedAccount(): Promise<Keypair> {
  const pair = Keypair.random()
  await fund(pair.publicKey())
  await drip(pair)
  return pair
}

// ---------------------------------------------------------------- operator

export const createMarket = (op: Keypair, terms: Terms, stalls: { payout: string; name: string }[], cover: bigint) =>
  send<number>('notch', 'create_market', op, {
    operator: op.publicKey(),
    token: deployment.token,
    terms,
    stalls,
    cover,
  })

export const admitStall = (op: Keypair, market: number, stall: { payout: string; name: string }) =>
  send<number>('notch', 'admit_stall', op, { market, stall })

export const openPurses = (op: Keypair, market: number, purses: { key: Uint8Array; deposit: bigint }[], expires: number) =>
  send<number[]>('notch', 'open_purses', op, {
    market,
    funder: op.publicKey(),
    purses: purses.map((p) => ({ key: p.key, deposit: p.deposit })),
    expires: BigInt(expires),
  })

export const fundCover = (from: Keypair, market: number, amount: bigint) =>
  send<null>('notch', 'fund_cover', from, { market, from: from.publicKey(), amount })

export const withdrawCover = (op: Keypair, market: number, amount: bigint) =>
  send<null>('notch', 'withdraw_cover', op, { market, amount })

/** Return what is left after the settlement window. Anyone may call these. */
export const closePurse = (payer: Keypair, purse: number) => send<bigint>('notch', 'close_purse', payer, { purse })
export const closeCard = (payer: Keypair, card: number) => send<bigint>('notch', 'close_card', payer, { card })

export interface NewCard {
  key: Uint8Array
  credential: Uint8Array
  start: number
  taps: number
  perTap: bigint
}

export const issueCards = (op: Keypair, market: number, cards: NewCard[], expires: number) =>
  send<number[]>('notch', 'issue_cards', op, {
    market,
    funder: op.publicKey(),
    cards: cards.map(({ perTap, ...c }) => ({ ...c, per_tap: perTap })),
    expires: BigInt(expires),
  })

// -------------------------------------------------------------- settlement

/** Most notes or taps to put in one transaction. */
export const BATCH = 20

/**
 * Settle notes from any stalls. `payer` only pays the network fee. Notes with
 * bad signatures are dropped first, because one would abort the whole batch.
 */
export async function settle(payer: Keypair, notes: Note[]): Promise<Sent<bigint[]> & { settled: Note[]; dropped: Note[] }> {
  const keys = new Map<number, Uint8Array>()
  await Promise.all([...new Set(notes.map((n) => n.purse))].map(async (id) => keys.set(id, (await readPurse(id)).key)))
  const good = await Promise.all(notes.map((n) => verifyNote(CONTRACT, new Uint8Array(keys.get(n.purse)!), n)))
  const settled = notes.filter((_, i) => good[i])
  const dropped = notes.filter((_, i) => !good[i])
  if (!settled.length) throw new Error('None of these notes has a valid signature')
  const sent = await send<bigint[]>('notch', 'settle', payer, {
    notes: settled,
  })
  return { ...sent, settled, dropped }
}

/** The same for card taps. */
export async function settleTaps(payer: Keypair, taps: Tap[]): Promise<Sent<bigint[]> & { settled: Tap[]; dropped: Tap[] }> {
  const keys = new Map<number, Uint8Array>()
  await Promise.all([...new Set(taps.map((t) => t.card))].map(async (id) => keys.set(id, (await readCard(id)).key)))
  const good = await Promise.all(taps.map((t) => verifyTap(CONTRACT, new Uint8Array(keys.get(t.card)!), t)))
  const settled = taps.filter((_, i) => good[i])
  const dropped = taps.filter((_, i) => !good[i])
  if (!settled.length) throw new Error('None of these card payments has a valid signature')
  const sent = await send<bigint[]>('notch', 'settle_taps', payer, {
    taps: settled.map(({ authData, clientData, ...t }) => ({ ...t, auth_data: authData, client_data: clientData })),
  })
  return { ...sent, settled, dropped }
}

// ------------------------------------------------------------------- views

export const readMarket = (id: number) => read<Market>('market', { id })
export const readPurse = (id: number) => read<Purse>('purse', { id })
export const readCard = (id: number) => read<Card>('card', { id })
export const readChallenge = (stall: number, amount: bigint) => read<Uint8Array>('challenge', { stall, amount })
export const readStall = (id: number) => read<Stall>('stall', { id })
export const readStalls = (market: number) => read<{ id: number; stall: Stall }[]>('stalls', { market })
export const readPaid = (purse: number, stall: number) => read<bigint>('paid', { purse, stall })
export const readMessage = (purse: number, stall: number, total: bigint) =>
  read<Uint8Array>('message', { purse, stall, total })

/** What a till saves before it loses signal. */
export async function takeSnapshot(market: number, now: number): Promise<Snapshot> {
  const [purses, cards] = await Promise.all([
    readAll<{ id: number; purse: Purse }>('purses', market),
    readAll<{ id: number; card: Card }>('cards', market),
  ])
  return {
    market,
    takenAt: now,
    purses: purses.map(({ id, purse }) => ({
      id,
      key: new Uint8Array(purse.key),
      limit: purse.limit,
      expires: Number(purse.expires),
    })),
    cards: cards.map(
      ({ id, card }): SavedCard => ({
        id,
        key: new Uint8Array(card.key),
        credential: new Uint8Array(card.credential),
        start: card.start,
        taps: card.taps,
        perTap: card.per_tap,
        expires: Number(card.expires),
      }),
    ),
  }
}

async function readAll<Row>(view: 'purses' | 'cards', market: number): Promise<Row[]> {
  const PAGE = 50
  const all: Row[] = []
  for (;;) {
    const rows = await read<Row[]>(view, { market, start: all.length, count: PAGE })
    all.push(...rows)
    if (rows.length < PAGE) return all
  }
}

// ------------------------------------------------------------- public books

/** Everything the contract holds about one market. Anyone can read it. */
export interface Books {
  market: Market
  stalls: { id: number; stall: Stall }[]
  purses: { id: number; purse: Purse }[]
  cards: { id: number; card: Card }[]
}

export async function readBooks(id: number): Promise<Books> {
  const [market, stalls, purses, cards] = await Promise.all([
    readMarket(id),
    readStalls(id),
    readAll<Books['purses'][number]>('purses', id),
    readAll<Books['cards'][number]>('cards', id),
  ])
  return { market, stalls, purses, cards }
}

export interface Activity {
  id: string
  kind: string
  at: number
  tx: string
  data: Record<string, number | bigint>
}

const LEDGERS_A_DAY = 17_280
const TOPICS: Record<string, string[]> = {
  market_created: ['market'],
  stall_admitted: ['market'],
  purse_opened: ['market'],
  card_issued: ['market'],
  overspent: ['market', 'purse'],
  settled: ['purse', 'stall'],
  tap_settled: ['card', 'stall'],
  purse_closed: ['purse'],
  card_closed: ['card'],
}

/** The last day of contract events that belong to this market, newest first. */
export async function readActivity(id: number, books: Books): Promise<Activity[]> {
  const server = new rpc.Server(deployment.rpc)
  const { sequence } = await server.getLatestLedger()
  const filters = [{ type: 'contract' as const, contractIds: [deployment.notch] }]
  const mine = {
    stall: new Set(books.stalls.map((s) => s.id)),
    purse: new Set(books.purses.map((p) => p.id)),
    card: new Set(books.cards.map((c) => c.id)),
  }
  const found: Activity[] = []
  let page = await server.getEvents({ startLedger: sequence - LEDGERS_A_DAY, filters, limit: 1000 })
  for (let calls = 1; ; calls++) {
    for (const e of page.events) {
      const [kind, ...topics] = e.topic.map((t: xdr.ScVal) => scValToNative(t)) as [string, ...number[]]
      const names = TOPICS[kind]
      if (!names) continue
      const data = { ...(scValToNative(e.value) as Activity['data']) }
      names.forEach((name, i) => (data[name] = topics[i]!))
      const ours =
        data.market !== undefined
          ? data.market === id
          : (['stall', 'purse', 'card'] as const).some((k) => mine[k].has(Number(data[k] ?? -1)))
      if (ours) found.push({ id: e.id, kind, at: Date.parse(e.ledgerClosedAt) / 1000, tx: e.txHash, data })
    }
    if (calls === 8 || !page.cursor || page.latestLedger - Number(BigInt(page.cursor.split('-')[0]!) >> 32n) < 5) break
    page = await server.getEvents({ cursor: page.cursor, filters, limit: 1000 })
  }
  return found.reverse()
}
