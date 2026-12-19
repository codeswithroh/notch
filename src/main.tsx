import '@fontsource-variable/albert-sans'
import '@fontsource-variable/hepta-slab'
import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import './style.css'
import { MarketPage } from './pages/Books.tsx'
import { Demo } from './pages/Demo.tsx'
import { Desk } from './pages/Desk.tsx'
import { Courier, Purse, TillPage } from './pages/Devices.tsx'
import { Home } from './pages/Home.tsx'

registerSW({ immediate: true })

function App() {
  const [route, setRoute] = useState(location.hash)
  useEffect(() => {
    const go = () => {
      setRoute(location.hash)
      scrollTo(0, 0)
    }
    addEventListener('hashchange', go)
    return () => removeEventListener('hashchange', go)
  }, [])
  const market = /^#\/market\/(\d{1,9})$/.exec(route)
  if (market) return <MarketPage key={market[1]} id={Number(market[1])} />
  switch (route) {
    case '#/demo':
      return <Demo />
    case '#/desk':
      return <Desk />
    case '#/purse':
      return <Purse />
    case '#/till':
      return <TillPage />
    case '#/courier':
      return <Courier />
    default:
      return <Home />
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
