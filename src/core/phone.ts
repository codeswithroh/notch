/** The shopper's phone. Everything here works with no network. */
import type { Unsigned } from './note.ts'

export interface PurseCard {
  id: number
  deposit: bigint
  /** Most this purse may spend at any one stall. */
  limit: bigint
  /** Unix seconds. */
  expires: number
}

export interface Payment {
  stall: number
  amount: bigint
  total: bigint
  at: number
}

export interface Phone {
  purse: PurseCard
  stalls: { id: number; name: string }[]
  /** Running total at each stall. */
  totals: Record<number, bigint>
  payments: Payment[]
}

/** What a till asks for. `known` is sent when the till and phone disagree. */
export interface Request {
  stall: number
  amount: bigint
  known?: { purse: number; total: bigint }
}

export type PhoneRefusal = 'expired' | 'unknown-stall' | 'bad-amount' | 'over-balance' | 'over-limit' | 'till-ahead'

export class PhoneRefused extends Error {
  constructor(readonly reason: PhoneRefusal) {
    super(reason)
  }
}

export const newPhone = (purse: PurseCard, stalls: Phone['stalls']): Phone => ({
  purse,
  stalls: stalls.map(({ id, name }) => ({ id, name })),
  totals: {},
  payments: [],
})

export const spent = (p: Phone): bigint => Object.values(p.totals).reduce((a, b) => a + b, 0n)
export const balance = (p: Phone): bigint => p.purse.deposit - spent(p)

/** Work out the note to sign and the phone's state once it is signed. */
export function pay(phone: Phone, request: Request, now: number): { phone: Phone; note: Unsigned } {
  const { purse } = phone
  const { stall, amount, known } = request
  if (now >= purse.expires) throw new PhoneRefused('expired')
  if (!phone.stalls.some((s) => s.id === stall)) throw new PhoneRefused('unknown-stall')
  if (amount <= 0n) throw new PhoneRefused('bad-amount')

  let before = phone.totals[stall] ?? 0n
  let payments = phone.payments
  if (known?.purse === purse.id && known.total !== before) {
    // A lower figure means the till never scanned our last note, so dropping it
    // is safe. A higher one claims payments this phone never made.
    if (known.total > before) throw new PhoneRefused('till-ahead')
    before = known.total
    payments = payments.filter((p) => p.stall !== stall || p.total <= before)
  }

  const total = before + amount
  const elsewhere = spent(phone) - (phone.totals[stall] ?? 0n)
  if (elsewhere + total > purse.deposit) throw new PhoneRefused('over-balance')
  if (total > purse.limit) throw new PhoneRefused('over-limit')
  return {
    note: { purse: purse.id, stall, total },
    phone: {
      ...phone,
      totals: { ...phone.totals, [stall]: total },
      payments: [...payments, { stall, amount, total, at: now }],
    },
  }
}
