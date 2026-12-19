/**
 * Tap cards: FIDO security keys used as offline money.
 *
 * The chip signs each sale together with a counter that it only ever raises. A
 * card is good for the counts `start + 1` to `start + taps`, each worth at most
 * `perTap`, and all of that is already deposited. So a till can tell from one
 * tap that it will be paid, without knowing what the card did elsewhere. The
 * checks here must match `contracts/notch/src/cards.rs`.
 */
import { type Bytes, concat, readUint, toBase64Url, uint } from './bytes.ts'
import { dollars } from './money.ts'
import { isLowS, lowS, SHA256, verifyBytes } from './note.ts'

/** What a till saves about a card. These terms never change. */
export interface SavedCard {
  id: number
  key: Bytes
  credential: Bytes
  start: number
  taps: number
  perTap: bigint
  expires: number
}

/** One sale, as the card signed it. */
export interface Tap {
  card: number
  stall: number
  amount: bigint
  authData: Bytes
  clientData: Bytes
  sig: Bytes
}

export type Assertion = Pick<Tap, 'authData' | 'clientData' | 'sig'>

/** Real keys and the practice card both look like this to the app. */
export interface Reader {
  sign(challenge: Bytes, credential: Bytes): Promise<Assertion>
}

const TAG = new TextEncoder().encode('NOTCH/c1')
const text = (s: string): Bytes => new Uint8Array(new TextEncoder().encode(s))
const digest = async (data: Bytes): Promise<Bytes> => new Uint8Array(await crypto.subtle.digest('SHA-256', data))

const USER_PRESENT = 1
export const countOf = (tap: Pick<Tap, 'authData'>) => Number(readUint(tap.authData.subarray(33, 37)))

/** Names no card. The key that signs it says which card paid. */
export const challengeFor = (contract: Uint8Array, stall: number, amount: bigint) =>
  digest(concat(TAG, contract, uint(stall, 4), uint(amount, 16)))

export async function verifyTap(contract: Uint8Array, key: Bytes, tap: Tap): Promise<boolean> {
  if (tap.authData.length < 37 || !(tap.authData[32]! & USER_PRESENT)) return false
  if (tap.sig.length !== 64 || !isLowS(tap.sig)) return false
  const challenge = toBase64Url(await challengeFor(contract, tap.stall, tap.amount))
  if (!new TextDecoder().decode(tap.clientData).startsWith(`{"type":"webauthn.get","challenge":"${challenge}"`)) return false
  return verifyBytes(key, tap.sig, concat(tap.authData, await digest(tap.clientData)))
}

/**
 * Charge one card. The reader must offer the key only this credential: when a
 * browser offers several, it asks the key about each and burns extra counts.
 */
export async function readTap(reader: Reader, contract: Uint8Array, card: SavedCard, stall: number, amount: bigint): Promise<Tap> {
  if (amount > card.perTap) throw new Error(`This card pays up to ${dollars(card.perTap)} a tap.`)
  const signed = await reader.sign(await challengeFor(contract, stall, amount), card.credential)
  return { card: card.id, stall, amount, ...signed }
}

// ----------------------------------------------------------------- real keys

/** Reads a USB or NFC security key through the browser. Works with no network. */
export const securityKey: Reader = {
  async sign(challenge, credential) {
    const found = (await navigator.credentials.get({
      publicKey: {
        challenge,
        userVerification: 'discouraged',
        timeout: 60_000,
        allowCredentials: [{ type: 'public-key', id: credential, transports: ['nfc', 'usb'] }],
      },
    })) as PublicKeyCredential | null
    if (!found) throw new Error('No card was read.')
    const r = found.response as AuthenticatorAssertionResponse
    return {
      authData: new Uint8Array(r.authenticatorData),
      clientData: new Uint8Array(r.clientDataJSON),
      sig: fromDer(new Uint8Array(r.signature)),
    }
  },
}

/** Set up a blank security key. Three touches: one to make a key pair and two to check how it counts. */
export async function enrollSecurityKey(): Promise<{ key: Bytes; credential: Bytes; start: number }> {
  const made = (await navigator.credentials.create({
    publicKey: {
      rp: { name: 'Notch' },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: 'Notch card', displayName: 'Notch card' },
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      // Passkeys synced between phones can be in two places at once. Only a separate key will do.
      authenticatorSelection: { authenticatorAttachment: 'cross-platform', residentKey: 'discouraged', userVerification: 'discouraged' },
      attestation: 'none',
    },
  })) as PublicKeyCredential | null
  const spki = made && (made.response as AuthenticatorAttestationResponse).getPublicKey()
  if (!made || !spki) throw new Error('This key cannot be used as a card.')
  const credential = new Uint8Array(made.rawId)
  const read = () => securityKey.sign(crypto.getRandomValues(new Uint8Array(32)), credential)
  const first = await read()
  const second = await read()
  return { key: new Uint8Array(spki).slice(-65), credential, start: checkCounts(first.authData, second.authData) }
}

const BACKUP_ELIGIBLE = 8

/** Refuse keys that do not count by one, or that can be copied between devices. Returns the latest count. */
export function checkCounts(first: Bytes, second: Bytes): number {
  const count = countOf({ authData: second })
  if (count === 0) throw new Error('This key does not count its signatures, so it cannot be a card.')
  if (count !== countOf({ authData: first }) + 1) throw new Error('This key skips counts, so its taps would run out early.')
  if (second[32]! & BACKUP_ELIGIBLE) throw new Error('This key can be copied to other devices, so it cannot be a card.')
  return count
}

/** Security keys return DER. The contract wants r and s, 32 bytes each, with the lower s. */
export function fromDer(der: Uint8Array): Bytes {
  const part = (at: number): [Bytes, number] => {
    const end = at + 2 + der[at + 1]!
    const raw = der.slice(at + 2, end)
    const value = raw.length > 32 ? raw.slice(raw.length - 32) : raw
    return [concat(new Uint8Array(32 - value.length), value), end]
  }
  const [r, next] = part(2)
  const [s] = part(next)
  return lowS(concat(r, s))
}

// ------------------------------------------------------------- practice card

/** What a practice card has to remember. Its private key is kept by the caller. */
export interface Practice {
  count: number
}

/**
 * Stands in for a security key when you do not have one. Signs the same bytes
 * with the same counter, but in software, so it proves the flow and not the chip.
 */
export function practiceCard(key: CryptoKey, state: Practice, onCount: (count: number) => void): Reader {
  return {
    async sign(challenge) {
      const count = state.count + 1
      onCount(count)
      const authData = concat(await digest(text('practice')), new Uint8Array([USER_PRESENT]), uint(count, 4))
      const clientData = text(`{"type":"webauthn.get","challenge":"${toBase64Url(challenge)}","origin":"practice","crossOrigin":false}`)
      const sig = new Uint8Array(await crypto.subtle.sign(SHA256, key, concat(authData, await digest(clientData))))
      return { authData, clientData, sig: lowS(sig) }
    },
  }
}
