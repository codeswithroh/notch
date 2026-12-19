import { useSyncExternalStore } from 'react'

/**
 * The network switch. Off means every request this page tries throws, so a sale
 * that works with it off works in airplane mode too.
 */
const realFetch = window.fetch.bind(window)
const listeners = new Set<() => void>()
let cut = false
let attempts = 0

const emit = () => {
  document.documentElement.dataset.network = isOnline() ? 'on' : 'off'
  for (const l of listeners) l()
}
const isOnline = () => !cut && navigator.onLine

export function setNetwork(on: boolean) {
  cut = !on
  sessionStorage.setItem('network', on ? 'on' : 'off')
  attempts = 0
  window.fetch = on
    ? realFetch
    : () => {
        attempts++
        return Promise.reject(new TypeError('The network is off'))
      }
  emit()
}

export const requestsWhileOff = () => attempts

window.addEventListener('online', emit)
window.addEventListener('offline', emit)
// Stay cut off across a reload, so reloading proves the app opens from the phone itself.
setNetwork(sessionStorage.getItem('network') !== 'off')

export const useOnline = () =>
  useSyncExternalStore((l) => {
    listeners.add(l)
    return () => listeners.delete(l)
  }, isOnline)
