/**
 * A note says "purse P has now spent a total of T at stall S", signed by the
 * phone that holds the purse. The bytes must match `note_message` in
 * contracts/notch/src/lib.rs.
 */
import { type Bytes, concat, uint } from './bytes.ts'

export interface Note {
  purse: number
  stall: number
  total: bigint
  sig: Bytes
}

export type Unsigned = Omit<Note, 'sig'>

const TAG = new TextEncoder().encode('NOTCH/v1')
const P256 = { name: 'ECDSA', namedCurve: 'P-256' } as const
export const SHA256 = { name: 'ECDSA', hash: 'SHA-256' } as const
const ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n

export function noteMessage(contract: Uint8Array, note: Unsigned): Bytes {
  if (contract.length !== 32) throw new RangeError('contract id must be 32 bytes')
  return concat(TAG, contract, uint(note.purse, 4), uint(note.stall, 4), uint(note.total, 16))
}

/** The private key cannot be exported, even by this app. */
export async function createKey(): Promise<{ pair: CryptoKeyPair; publicKey: Bytes }> {
  const pair = await crypto.subtle.generateKey(P256, false, ['sign', 'verify'])
  return { pair, publicKey: new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)) }
}

export async function signNote(contract: Uint8Array, key: CryptoKey, note: Unsigned): Promise<Note> {
  const sig = new Uint8Array(await crypto.subtle.sign(SHA256, key, noteMessage(contract, note)))
  return { ...note, sig: lowS(sig) }
}

export async function verifyNote(contract: Uint8Array, publicKey: Bytes, note: Note): Promise<boolean> {
  if (note.sig.length !== 64 || !isLowS(note.sig)) return false
  return verifyBytes(publicKey, note.sig, noteMessage(contract, note))
}

export async function verifyBytes(publicKey: Bytes, sig: Bytes, message: Bytes): Promise<boolean> {
  const key = await crypto.subtle.importKey('raw', publicKey, P256, false, ['verify'])
  return crypto.subtle.verify(SHA256, key, sig, message)
}

const readS = (sig: Uint8Array) => sig.subarray(32).reduce((n, b) => (n << 8n) | BigInt(b), 0n)
export const isLowS = (sig: Uint8Array) => readS(sig) <= ORDER / 2n

/** Stellar accepts only the lower of the two valid S values. WebCrypto returns either. */
export function lowS(sig: Bytes): Bytes {
  return isLowS(sig) ? sig : concat(sig.subarray(0, 32), uint(ORDER - readS(sig), 32))
}
