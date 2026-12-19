/** Byte helpers shared by every role. No dependencies, so they work offline. */

/** WebCrypto wants views over a plain ArrayBuffer. */
export type Bytes = Uint8Array<ArrayBuffer>

export function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

/** Unsigned big-endian integer, exactly `size` bytes. */
export function uint(value: bigint | number, size: number): Bytes {
  let left = BigInt(value)
  if (left < 0n || left >= 1n << BigInt(size * 8)) throw new RangeError(`${value} does not fit in ${size} bytes`)
  const out = new Uint8Array(size)
  for (let i = size - 1; i >= 0; i--) {
    out[i] = Number(left & 0xffn)
    left >>= 8n
  }
  return out
}

export function readUint(bytes: Uint8Array): bigint {
  return bytes.reduce((n, b) => (n << 8n) | BigInt(b), 0n)
}

export function toBase64Url(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

export function fromBase64Url(text: string): Bytes {
  const s = atob(text.replaceAll('-', '+').replaceAll('_', '/'))
  return Uint8Array.from(s, (c) => c.charCodeAt(0))
}

/** JSON that keeps bigints and bytes, for saving state on the device. */
export function pack(value: unknown): string {
  return JSON.stringify(value, (_, v) => {
    if (typeof v === 'bigint') return { $n: v.toString() }
    if (v instanceof Uint8Array) return { $b: toBase64Url(v) }
    return v
  })
}

export function unpack<T>(text: string): T {
  return JSON.parse(text, (_, v) => {
    if (v && typeof v === 'object') {
      if (typeof v.$n === 'string') return BigInt(v.$n)
      if (typeof v.$b === 'string') return fromBase64Url(v.$b)
    }
    return v
  })
}
