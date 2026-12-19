/** Amounts are integers with 7 decimals, as on Stellar. */
export const UNIT = 10_000_000n

export function dollars(amount: bigint): string {
  const cents = (amount < 0n ? -amount : amount) / (UNIT / 100n)
  const whole = (cents / 100n).toString().replace(/\B(?=(\d{3})+$)/g, ',')
  return `${amount < 0n ? '-' : ''}$${whole}.${(cents % 100n).toString().padStart(2, '0')}`
}

/** Parse "4.50". Returns null for anything that is not a positive amount. */
export function parseDollars(text: string): bigint | null {
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(text.trim())
  if (!m) return null
  const amount = BigInt(m[1]!) * UNIT + BigInt((m[2] ?? '').padEnd(2, '0')) * (UNIT / 100n)
  return amount > 0n ? amount : null
}
