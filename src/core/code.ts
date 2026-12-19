/** The QR codes phones, tills and couriers show each other. */
import { type Bytes, concat, fromBase64Url, readUint, toBase64Url, uint } from './bytes.ts'
import type { Tap } from './card.ts'
import type { Note } from './note.ts'
import type { Request } from './phone.ts'

export type Code =
  | { kind: 'request'; request: Request }
  | { kind: 'notes'; notes: Note[] }
  | { kind: 'taps'; taps: Tap[] }
  | { kind: 'key'; publicKey: Bytes }
  | { kind: 'purse'; market: number; purse: number }
  | { kind: 'stall'; market: number; stall: number }
  | { kind: 'payout'; address: string; name: string }

const PREFIX = { request: 'NR1', notes: 'NN1', taps: 'NT1', key: 'NK1', purse: 'NP1', stall: 'NS1', payout: 'NA1' } as const
const NOTE_SIZE = 80
const TAP_HEAD = 84

function body(code: Code): Uint8Array {
  switch (code.kind) {
    case 'request': {
      const { stall, amount, known } = code.request
      const head = concat(uint(stall, 4), uint(amount, 8))
      return known ? concat(head, uint(known.purse, 4), uint(known.total, 8)) : head
    }
    case 'notes':
      return concat(...code.notes.map((n) => concat(uint(n.purse, 4), uint(n.stall, 4), uint(n.total, 8), n.sig)))
    case 'taps':
      return concat(
        ...code.taps.map((t) =>
          concat(
            uint(t.card, 4),
            uint(t.stall, 4),
            uint(t.amount, 8),
            t.sig,
            uint(t.authData.length, 2),
            uint(t.clientData.length, 2),
            t.authData,
            t.clientData,
          ),
        ),
      )
    case 'key':
      return code.publicKey
    case 'purse':
      return concat(uint(code.market, 4), uint(code.purse, 4))
    case 'stall':
      return concat(uint(code.market, 4), uint(code.stall, 4))
    case 'payout':
      return new TextEncoder().encode(code.address + code.name)
  }
}

export const encode = (code: Code): string => `${PREFIX[code.kind]}.${toBase64Url(body(code))}`

/** Returns null for anything that is not a well-formed Notch code. */
export function decode(text: string): Code | null {
  const [prefix, rest] = text.trim().split('.', 2)
  if (!rest) return null
  let b: Bytes
  try {
    b = fromBase64Url(rest)
  } catch {
    return null
  }
  const u32 = (at: number) => Number(readUint(b.subarray(at, at + 4)))
  const u64 = (at: number) => readUint(b.subarray(at, at + 8))
  switch (prefix) {
    case PREFIX.request: {
      if (b.length !== 12 && b.length !== 24) return null
      const request: Request = { stall: u32(0), amount: u64(4) }
      if (b.length === 24) request.known = { purse: u32(12), total: u64(16) }
      return { kind: 'request', request }
    }
    case PREFIX.notes: {
      if (!b.length || b.length % NOTE_SIZE) return null
      const notes: Note[] = []
      for (let at = 0; at < b.length; at += NOTE_SIZE)
        notes.push({ purse: u32(at), stall: u32(at + 4), total: u64(at + 8), sig: b.slice(at + 16, at + NOTE_SIZE) })
      return { kind: 'notes', notes }
    }
    case PREFIX.taps: {
      const taps: Tap[] = []
      for (let at = 0; at < b.length; ) {
        if (b.length < at + TAP_HEAD) return null
        const u16 = (i: number) => Number(readUint(b.subarray(i, i + 2)))
        const client = at + TAP_HEAD + u16(at + 80)
        const end = client + u16(at + 82)
        if (b.length < end) return null
        taps.push({
          card: u32(at),
          stall: u32(at + 4),
          amount: u64(at + 8),
          sig: b.slice(at + 16, at + 80),
          authData: b.slice(at + TAP_HEAD, client),
          clientData: b.slice(client, end),
        })
        at = end
      }
      return taps.length ? { kind: 'taps', taps } : null
    }
    case PREFIX.key:
      return b.length === 65 && b[0] === 4 ? { kind: 'key', publicKey: b } : null
    case PREFIX.purse:
      return b.length === 8 ? { kind: 'purse', market: u32(0), purse: u32(4) } : null
    case PREFIX.stall:
      return b.length === 8 ? { kind: 'stall', market: u32(0), stall: u32(4) } : null
    case PREFIX.payout: {
      const s = new TextDecoder().decode(b)
      return s.length > 56 && /^[GC][A-Z2-7]{55}$/.test(s.slice(0, 56))
        ? { kind: 'payout', address: s.slice(0, 56), name: s.slice(56) }
        : null
    }
    default:
      return null
  }
}
