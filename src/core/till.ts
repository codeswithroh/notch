/**
 * The stall's till. `accept` runs with no network and applies exactly the
 * checks the contract's guarantee depends on.
 */
import type { Bytes } from './bytes.ts'
import { countOf, type SavedCard, type Tap, verifyTap } from './card.ts'
import { type Note, verifyNote } from './note.ts'
import type { Request } from './phone.ts'

export interface SavedPurse {
  id: number
  key: Bytes
  limit: bigint
  expires: number
}

/** Copied from the contract while online. Purse terms never change, so it cannot go stale. */
export interface Snapshot {
  market: number
  purses: SavedPurse[]
  cards: SavedCard[]
  takenAt: number
}

export interface Sale {
  /** Set when a phone paid. */
  purse?: number
  /** Set when a card paid. */
  card?: number
  amount: bigint
  at: number
}

export interface Till {
  stall: number
  snapshot: Snapshot
  /** The newest note from each purse. Older ones are worthless. */
  notes: Record<number, Note>
  /** Totals already paid on Stellar, by purse. */
  settled: Record<number, bigint>
  /** Every card sale. Unlike notes, each one counts by itself. */
  taps: Tap[]
  /** Card sales already paid on Stellar, as `tapId`s. */
  settledTaps: string[]
  sales: Sale[]
}

export type TillRefusal =
  | 'other-stall'
  | 'unknown-purse'
  | 'expired'
  | 'bad-signature'
  | 'already-used'
  | 'wrong-amount'
  | 'over-limit'
  | 'unknown-card'
  | 'card-empty'
  | 'old-count'

export class TillRefused extends Error {
  constructor(
    readonly reason: TillRefusal,
    /** Show this request instead so the phone can catch up. */
    readonly retry?: Request,
  ) {
    super(reason)
  }
}

export const newTill = (stall: number, snapshot: Snapshot): Till => ({
  stall,
  snapshot,
  notes: {},
  settled: {},
  taps: [],
  settledTaps: [],
  sales: [],
})

export async function accept(till: Till, contract: Uint8Array, note: Note, amount: bigint, now: number): Promise<Till> {
  if (note.stall !== till.stall) throw new TillRefused('other-stall')
  const purse = till.snapshot.purses.find((p) => p.id === note.purse)
  if (!purse) throw new TillRefused('unknown-purse')
  if (now >= purse.expires) throw new TillRefused('expired')
  if (!(await verifyNote(contract, purse.key, note))) throw new TillRefused('bad-signature')

  const before = till.notes[note.purse]?.total ?? 0n
  const retry: Request = { stall: till.stall, amount, known: { purse: note.purse, total: before } }
  if (note.total <= before) throw new TillRefused('already-used', retry)
  if (note.total > purse.limit) throw new TillRefused('over-limit')
  if (note.total !== before + amount) throw new TillRefused('wrong-amount', retry)
  return {
    ...till,
    notes: { ...till.notes, [note.purse]: note },
    sales: [...till.sales, { purse: note.purse, amount, at: now }],
  }
}

/** Counts a card has used so far, at every stall. The chip itself reports it. */
export const tapsUsed = (card: SavedCard, tap: Tap) => countOf(tap) - card.start

export async function acceptTap(till: Till, contract: Uint8Array, tap: Tap, now: number): Promise<Till> {
  if (tap.stall !== till.stall) throw new TillRefused('other-stall')
  const card = till.snapshot.cards.find((c) => c.id === tap.card)
  if (!card) throw new TillRefused('unknown-card')
  if (now >= card.expires) throw new TillRefused('expired')
  if (!(await verifyTap(contract, card.key, tap))) throw new TillRefused('bad-signature')
  if (tap.amount <= 0n || tap.amount > card.perTap) throw new TillRefused('over-limit')
  const used = tapsUsed(card, tap)
  if (used > card.taps) throw new TillRefused('card-empty')
  // A genuine chip never repeats a count or goes back.
  const last = Math.max(0, ...till.taps.filter((t) => t.card === tap.card).map((t) => tapsUsed(card, t)))
  if (used <= last) throw new TillRefused('old-count')
  return {
    ...till,
    taps: [...till.taps, tap],
    sales: [...till.sales, { card: tap.card, amount: tap.amount, at: now }],
  }
}

export const tapId = (tap: Tap) => `${tap.card}:${countOf(tap)}`

export const unsettledTaps = (till: Till): Tap[] => till.taps.filter((t) => !till.settledTaps.includes(tapId(t)))

export function markTapsSettled(till: Till, taps: Tap[]): Till {
  const mine = taps.filter((t) => t.stall === till.stall).map(tapId)
  return { ...till, settledTaps: [...new Set([...till.settledTaps, ...mine])] }
}

export const unsettled = (till: Till): Note[] =>
  Object.values(till.notes).filter((n) => n.total > (till.settled[n.purse] ?? 0n))

export const takings = (till: Till): bigint =>
  Object.values(till.notes).reduce((sum, n) => sum + n.total, 0n) + till.taps.reduce((sum, t) => sum + t.amount, 0n)

export function markSettled(till: Till, notes: Note[]): Till {
  const settled = { ...till.settled }
  for (const n of notes) {
    if (n.stall === till.stall && n.total > (settled[n.purse] ?? 0n)) settled[n.purse] = n.total
  }
  return { ...till, settled }
}

/** Merge notes carried from several stalls, keeping the newest per purse and stall. */
export function mergeNotes(...lists: Note[][]): Note[] {
  const best = new Map<string, Note>()
  for (const note of lists.flat()) {
    const key = `${note.purse}:${note.stall}`
    const other = best.get(key)
    if (!other || note.total > other.total) best.set(key, note)
  }
  return [...best.values()]
}

/** Keep one copy of each card sale, however many times it is carried. */
export function mergeTaps(...lists: Tap[][]): Tap[] {
  return [...new Map(lists.flat().map((t) => [`${tapId(t)}:${t.stall}`, t])).values()]
}
