import { setNetwork, useOnline } from './network.ts'

export function Top() {
  const online = useOnline()
  return (
    <nav className="top" aria-label="Main">
      <a className="brand" href="#/">
        Notch
      </a>
      <a href="#/demo">Live demo</a>
      <a href="#/desk">Dashboard</a>
      {!online && navigator.onLine && (
        <button type="button" onClick={() => setNetwork(true)}>
          Turn the network on
        </button>
      )}
    </nav>
  )
}
