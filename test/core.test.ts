import { describe, expect, it } from 'vitest'
import { type Bytes, pack, unpack } from '../src/core/bytes.ts'
import { decode, encode } from '../src/core/code.ts'
import { dollars, parseDollars, UNIT } from '../src/core/money.ts'
import { createKey, type Note, noteMessage, signNote, verifyNote } from '../src/core/note.ts'
import { balance, newPhone, pay, type Phone, PhoneRefused, type Request } from '../src/core/phone.ts'
import { checkCounts, countOf, fromDer, practiceCard, readTap, type SavedCard, type Tap, verifyTap } from '../src/core/card.ts'
import { accept, acceptTap, markSettled, markTapsSettled, unsettledTaps, mergeNotes, newTill, type Till, TillRefused, takings, unsettled } from '../src/core/till.ts'

import recorded from './chromium-assertion.json' with { type: 'json' }

const CONTRACT = new Uint8Array(32).fill(7) as Bytes
const NOW = 1_800_000_000
const LATER = NOW + 3600
const usd = (n: number) => BigInt(Math.round(n * 100)) * (UNIT / 100n)

async function market(deposit = usd(20), limit = usd(20)) {
  const { pair, publicKey } = await createKey()
  const snapshot = { market: 1, takenAt: NOW, cards: [], purses: [{ id: 5, key: publicKey, limit, expires: LATER }] }
  const stalls = [{ id: 1, name: 'Bread' }, { id: 2, name: 'Fruit' }, { id: 3, name: 'Fish' }]
  const phone = newPhone({ id: 5, deposit, limit, expires: LATER }, stalls)
  const tills = stalls.map((s) => newTill(s.id, snapshot))
  const buy = async (p: Phone, t: Till, request: Request, now = NOW) => {
    const paid = pay(p, request, now)
    const note = await signNote(CONTRACT, pair.privateKey, paid.note)
    return { phone: paid.phone, note, till: await accept(t, CONTRACT, note, request.amount, now) }
  }
  const sign = (n: Omit<Note, 'sig'>) => signNote(CONTRACT, pair.privateKey, n)
  return { phone, tills, buy, sign, publicKey }
}

const refusal = async (run: () => unknown) => {
  try {
    await run()
  } catch (e) {
    if (e instanceof TillRefused || e instanceof PhoneRefused) return e.reason
    throw e
  }
  return 'accepted'
}

describe('notes', () => {
  it('lays out the signed bytes as the contract does', () => {
    const msg = noteMessage(CONTRACT, { purse: 1, stall: 2, total: 258n })
    expect(msg.length).toBe(64)
    expect(new TextDecoder().decode(msg.subarray(0, 8))).toBe('NOTCH/v1')
    expect([...msg.subarray(40)]).toEqual([0, 0, 0, 1, 0, 0, 0, 2, ...Array(14).fill(0), 1, 2])
  })

  it('always signs with the low S that Stellar requires, and refuses high S', async () => {
    const { pair, publicKey } = await createKey()
    for (let i = 1; i <= 40; i++) {
      const note = await signNote(CONTRACT, pair.privateKey, { purse: 1, stall: 1, total: BigInt(i) })
      expect(note.sig[32]! < 0x80).toBe(true)
      expect(await verifyNote(CONTRACT, publicKey, note)).toBe(true)
    }
  })

  it('rejects any changed field', async () => {
    const { sign, publicKey } = await market()
    const note = await sign({ purse: 5, stall: 1, total: 100n })
    for (const bad of [{ purse: 6 }, { stall: 2 }, { total: 101n }])
      expect(await verifyNote(CONTRACT, publicKey, { ...note, ...bad })).toBe(false)
    expect(await verifyNote(new Uint8Array(32), publicKey, note)).toBe(false)
  })
})

describe('an honest phone', () => {
  it('pays offline and keeps a running total at each stall', async () => {
    const m = await market()
    let a = await m.buy(m.phone, m.tills[0]!, { stall: 1, amount: usd(4.5) })
    a = await m.buy(a.phone, a.till, { stall: 1, amount: usd(2) })
    const b = await m.buy(a.phone, m.tills[1]!, { stall: 2, amount: usd(3) })
    expect(a.note.total).toBe(usd(6.5))
    expect(balance(b.phone)).toBe(usd(10.5))
    expect(takings(a.till)).toBe(usd(6.5))
    expect(a.till.sales).toHaveLength(2)
  })

  it('refuses to overspend, exceed the limit, pay strangers or pay late', async () => {
    const { phone } = await market(usd(20), usd(12))
    const { phone: used } = pay(phone, { stall: 1, amount: usd(12) }, NOW)
    expect(await refusal(() => pay(used, { stall: 2, amount: usd(9) }, NOW))).toBe('over-balance')
    expect(await refusal(() => pay(used, { stall: 1, amount: usd(1) }, NOW))).toBe('over-limit')
    expect(await refusal(() => pay(phone, { stall: 9, amount: usd(1) }, NOW))).toBe('unknown-stall')
    expect(await refusal(() => pay(phone, { stall: 1, amount: 0n }, NOW))).toBe('bad-amount')
    expect(await refusal(() => pay(phone, { stall: 1, amount: usd(1) }, LATER))).toBe('expired')
  })

  it('recovers when a note was signed but never scanned', async () => {
    const m = await market()
    const lost = pay(m.phone, { stall: 1, amount: usd(5) }, NOW)
    const next = pay(lost.phone, { stall: 1, amount: usd(5) }, NOW)
    const note = await m.sign(next.note)
    let retry: Request | undefined
    try {
      await accept(m.tills[0]!, CONTRACT, note, usd(5), NOW)
    } catch (e) {
      retry = (e as TillRefused).retry
    }
    expect(retry).toEqual({ stall: 1, amount: usd(5), known: { purse: 5, total: 0n } })
    const fixed = await m.buy(next.phone, m.tills[0]!, retry!)
    expect(fixed.note.total).toBe(usd(5))
    expect(balance(fixed.phone)).toBe(usd(15))
    expect(fixed.phone.payments).toHaveLength(1)
  })

  it('will not sign for payments a till invents', async () => {
    const { phone } = await market()
    const lie = { stall: 1, amount: usd(1), known: { purse: 5, total: usd(8) } }
    expect(await refusal(() => pay(phone, lie, NOW))).toBe('till-ahead')
  })
})

describe('a till with no network', () => {
  it('refuses every note the contract would not honour', async () => {
    const m = await market(usd(20), usd(12))
    const till = m.tills[0]!
    const at = (note: Note, amount: bigint, now = NOW) => refusal(() => accept(till, CONTRACT, note, amount, now))
    const good = await m.sign({ purse: 5, stall: 1, total: usd(4) })

    expect(await at(good, usd(4))).toBe('accepted')
    expect(await at(await m.sign({ purse: 5, stall: 2, total: usd(4) }), usd(4))).toBe('other-stall')
    expect(await at({ ...good, purse: 6 }, usd(4))).toBe('unknown-purse')
    expect(await at(good, usd(4), LATER)).toBe('expired')
    expect(await at({ ...good, total: usd(5) }, usd(5))).toBe('bad-signature')
    expect(await at(good, usd(5))).toBe('wrong-amount')
    expect(await at(await m.sign({ purse: 5, stall: 1, total: usd(13) }), usd(13))).toBe('over-limit')
    const after = await accept(till, CONTRACT, good, usd(4), NOW)
    expect(await refusal(() => accept(after, CONTRACT, good, usd(4), NOW))).toBe('already-used')
  })

  it('cannot see a restored phone spend twice, so every stall accepts', async () => {
    const m = await market()
    const backup = m.phone
    for (const [i, till] of m.tills.entries()) {
      const sale = await m.buy(backup, till, { stall: i + 1, amount: usd(20) })
      expect(takings(sale.till)).toBe(usd(20))
    }
  })

  it('tracks what has settled', async () => {
    const m = await market()
    const { till, note } = await m.buy(m.phone, m.tills[0]!, { stall: 1, amount: usd(4) })
    expect(unsettled(till)).toEqual([note])
    expect(unsettled(markSettled(till, [note]))).toEqual([])
  })
})

async function cardMarket(taps = 3) {
  const { pair, publicKey } = await createKey()
  const credential = new Uint8Array(48).fill(3)
  const state = { count: 41 }
  const reader = practiceCard(pair.privateKey, state, (n) => (state.count = n))
  const card: SavedCard = { id: 9, key: publicKey, credential, start: 41, taps, perTap: usd(5), expires: LATER }
  const snapshot = { market: 1, takenAt: NOW, purses: [], cards: [card] }
  // `perTap` is raised so tests can sign sales the till should refuse.
  const tap = (stall: number, amount: bigint) => readTap(reader, CONTRACT, { ...card, perTap: usd(99) }, stall, amount)
  return { tap, state, reader, card, tills: [1, 2, 3].map((id) => newTill(id, snapshot)) }
}

describe('tap cards with no network', () => {
  it('lets a till that has never met the card see it is empty', async () => {
    const { tap, tills } = await cardMarket(3)
    for (const till of tills) {
      const after = await acceptTap(till, CONTRACT, await tap(till.stall, usd(5)), NOW)
      expect(takings(after)).toBe(usd(5))
    }
    const fresh = tills[2]!
    expect(await refusal(async () => acceptTap(fresh, CONTRACT, await tap(3, usd(1)), NOW))).toBe('card-empty')
  })

  it('refuses every tap the contract would not honour', async () => {
    const { tap, tills, state } = await cardMarket(9)
    const till = tills[0]!
    const at = (t: Tap, now = NOW) => refusal(() => acceptTap(till, CONTRACT, t, now))
    const good = await tap(1, usd(2))
    expect(await at(good)).toBe('accepted')
    expect(await at(await tap(2, usd(2)))).toBe('other-stall')
    expect(await at({ ...good, card: 8 })).toBe('unknown-card')
    expect(await at(good, LATER)).toBe('expired')
    expect(await at({ ...good, amount: usd(3) })).toBe('bad-signature')
    expect(await at(await tap(1, usd(6)))).toBe('over-limit')
    const wound = { ...good, authData: good.authData.slice() as Bytes }
    wound.authData[36] = 1
    expect(await at(wound)).toBe('bad-signature')
    const after = await acceptTap(till, CONTRACT, good, NOW)
    state.count = 41
    expect(await refusal(async () => acceptTap(after, CONTRACT, await tap(1, usd(2)), NOW))).toBe('old-count')
  })

  it('tracks what has settled', async () => {
    const { tap, tills } = await cardMarket()
    const [a, b] = [await tap(1, usd(1)), await tap(1, usd(2))]
    const till = await acceptTap(await acceptTap(tills[0]!, CONTRACT, a, NOW), CONTRACT, b, NOW)
    expect(unsettledTaps(markTapsSettled(till, [a]))).toEqual([b])
  })

  it('does not burn a tap on a price the card cannot pay', async () => {
    const { reader, card, state } = await cardMarket()
    await expect(readTap(reader, CONTRACT, card, 1, usd(6))).rejects.toThrow('up to $5.00 a tap')
    expect(state.count).toBe(41)
  })

  it('refuses keys that cannot be cards', () => {
    const auth = (flags: number, count: number) => new Uint8Array([...new Array(32).fill(0), flags, 0, 0, 0, count])
    expect(checkCounts(auth(1, 6), auth(1, 7))).toBe(7)
    expect(() => checkCounts(auth(1, 0), auth(1, 0))).toThrow('does not count')
    expect(() => checkCounts(auth(1, 5), auth(1, 7))).toThrow('skips')
    expect(() => checkCounts(auth(9, 6), auth(9, 7))).toThrow('copied')
  })

  it('accepts what a browser and a FIDO2 key really produce', async () => {
    const hex = (h: string) => new Uint8Array(Buffer.from(h, 'hex'))
    const key = hex(recorded.key)
    const tap: Tap = {
      card: 1,
      stall: 1,
      amount: usd(5),
      authData: hex(recorded.authData),
      clientData: new Uint8Array(new TextEncoder().encode(recorded.clientData)),
      sig: fromDer(hex(recorded.der)),
    }
    expect(await verifyTap(CONTRACT, key, tap)).toBe(true)
    expect(await verifyTap(CONTRACT, key, { ...tap, stall: 2 })).toBe(false)
  })

  it('reads DER signatures with short and padded numbers', () => {
    const r = [0, ...new Array(32).fill(0x80)]
    const raw = fromDer(new Uint8Array([0x30, 38, 2, 33, ...r, 2, 1, 5]))
    expect([...raw]).toEqual([...new Array(32).fill(0x80), ...new Array(31).fill(0), 5])
  })

  it('carries taps in a QR code', async () => {
    const { tap } = await cardMarket()
    const taps = [await tap(1, usd(1)), await tap(2, usd(2))]
    const read = decode(encode({ kind: 'taps', taps }))
    expect(read).toEqual({ kind: 'taps', taps })
    expect(countOf(taps[1]!)).toBe(43)
    expect(decode(encode({ kind: 'taps', taps }).slice(0, -8))).toBeNull()
  })
})

describe('codes and storage', () => {
  it('round-trips every QR code', async () => {
    const { sign, publicKey } = await market()
    const notes = [await sign({ purse: 5, stall: 1, total: 1n }), await sign({ purse: 5, stall: 2, total: usd(9) })]
    const address = `G${'A'.repeat(55)}`
    for (const code of [
      { kind: 'request', request: { stall: 3, amount: usd(4.5) } },
      { kind: 'request', request: { stall: 3, amount: 1n, known: { purse: 5, total: 0n } } },
      { kind: 'notes', notes },
      { kind: 'key', publicKey },
      { kind: 'purse', market: 1, purse: 5 },
      { kind: 'stall', market: 1, stall: 2 },
      { kind: 'payout', address, name: 'Amina’s bread' },
    ] as const)
      expect(decode(encode(code as Parameters<typeof encode>[0]))).toEqual(code)
  })

  it('returns null for junk', () => {
    for (const junk of ['', 'hello', 'NN1.', 'NN1.AAAA', 'NR1.AA', 'NK1.AAAA', 'XX1.AAAA', 'NN1.%%%', 'https://a.b/c'])
      expect(decode(junk)).toBeNull()
  })

  it('keeps the newest note when merging', async () => {
    const { sign } = await market()
    const [a1, a2, b] = [
      await sign({ purse: 5, stall: 1, total: 1n }),
      await sign({ purse: 5, stall: 1, total: 2n }),
      await sign({ purse: 5, stall: 2, total: 1n }),
    ]
    expect(mergeNotes([a2, b], [a1])).toEqual([a2, b])
  })

  it('saves bigints and bytes', () => {
    const value = { a: 5n, b: new Uint8Array([1, 255]), c: [{ d: -1n }] }
    expect(unpack(pack(value))).toEqual(value)
  })

  it('formats and parses money', () => {
    expect(dollars(usd(1234.5))).toBe('$1,234.50')
    expect(dollars(-usd(0.05))).toBe('-$0.05')
    expect(parseDollars('4.5')).toBe(usd(4.5))
    for (const bad of ['', '0', '-1', '1.234', 'x', '1e3']) expect(parseDollars(bad)).toBeNull()
  })
})
