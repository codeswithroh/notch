import { useCallback, useState } from 'react'
import { pack, unpack } from '../core/bytes.ts'
import { deployment } from '../core/chain.ts'

/** Kept apart by contract, so a redeploy never meets data from the old one. */
const SPACE = `notch:${deployment.notch.slice(0, 12)}`

/** React state that survives closing the app. */
export function useSaved<T>(key: string, initial: T): [T, (next: T | ((old: T) => T)) => void] {
  const name = `${SPACE}:${key}`
  const [value, set] = useState<T>(() => {
    try {
      const text = localStorage.getItem(name)
      return text === null ? initial : unpack<T>(text)
    } catch {
      return initial
    }
  })
  const save = useCallback(
    (next: T | ((old: T) => T)) =>
      set((old) => {
        const value = next instanceof Function ? next(old) : next
        localStorage.setItem(name, pack(value))
        return value
      }),
    [name],
  )
  return [value, save]
}

/** Signing keys live in IndexedDB, the only place a non-exportable key can be saved. */
function keys<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('notch', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('keys')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const request = run(open.result.transaction('keys', mode).objectStore('keys'))
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    }
  })
}

export const saveKey = (name: string, key: CryptoKey) => keys('readwrite', (s) => s.put(key, name))
export const loadKey = (name: string) => keys<CryptoKey | undefined>('readonly', (s) => s.get(name))
