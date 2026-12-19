/** The tap card in miniature. Real signatures and the real till check, with nothing sent anywhere. */
import { useRef, useState } from 'react'
import { practiceCard, readTap, type SavedCard } from '../core/card.ts'
import { CONTRACT } from '../core/chain.ts'
import { dollars, UNIT } from '../core/money.ts'
import { createKey } from '../core/note.ts'
import { acceptTap, newTill, takings, type Till } from '../core/till.ts'
import { CardFace, now } from '../ui/parts.tsx'

const TAPS = 4
const PRICES = [3n * UNIT, 4n * UNIT, 2n * UNIT]
const NAMES = ['Bread', 'Fruit', 'Medicine']

async function freshCard() {
  const { pair, publicKey } = await createKey()
  const saved: SavedCard = {
    id: 1,
    key: publicKey,
    credential: new Uint8Array(16),
    start: 0,
    taps: TAPS,
    perTap: 5n * UNIT,
    expires: now() + 86_400,
  }
  const state = { count: 0 }
  const reader = practiceCard(pair.privateKey, state, (n) => (state.count = n))
  return { saved, reader }
}

const freshTills = (): Till[] => NAMES.map((_, i) => newTill(i + 1, { market: 0, purses: [], cards: [], takenAt: 0 }))

export function TryCard() {
  const card = useRef<ReturnType<typeof freshCard>>(undefined)
  const tapping = useRef(false)
  const [tills, setTills] = useState(freshTills)
  const [used, setUsed] = useState(0)
  const [said, setSaid] = useState<{ stall: number; ok: boolean } | null>(null)

  const tap = async (i: number) => {
    if (tapping.current) return
    tapping.current = true
    try {
      card.current ??= freshCard()
      const { saved, reader } = await card.current
      const till = { ...tills[i]!, snapshot: { ...tills[i]!.snapshot, cards: [saved] } }
      const paid = await readTap(reader, CONTRACT, saved, till.stall, PRICES[i]!)
      setUsed((n) => Math.min(TAPS, n + 1))
      const next = await acceptTap(till, CONTRACT, paid, now()).catch(() => null)
      if (next) setTills((all) => all.map((t, at) => (at === i ? next : t)))
      setSaid({ stall: i, ok: !!next })
    } finally {
      tapping.current = false
    }
  }

  const refused = said && !said.ok
  return (
    <section className="try night" aria-label="Try the tap card">
      <p className="try-say" aria-live="polite">
        {!said
          ? `This card has ${TAPS} taps. Nothing here uses the internet.`
          : refused
            ? `${NAMES[said.stall]} refused it. The chip’s count is past ${TAPS}, and no stall had to ask another.`
            : used === TAPS
              ? `${NAMES[said.stall]} took the last tap. Now try any stall again.`
              : `${NAMES[said.stall]} took tap ${used} of ${TAPS}.`}
      </p>
      <div className={`try-card ${refused ? 'shake' : ''}`} key={refused ? `no${said.stall}` : 'card'}>
        <CardFace taps={TAPS} used={used} />
      </div>
      <div className="try-stalls">
        {NAMES.map((name, i) => (
          <button type="button" key={name} className={`stall-${i}`} onClick={() => tap(i)}>
            <span className="awning" aria-hidden="true" />
            <b>{name}</b>
            <span>Tap for {dollars(PRICES[i]!).replace('.00', '')}</span>
            <small>{dollars(takings(tills[i]!)).replace('.00', '')} taken</small>
          </button>
        ))}
      </div>
      <button
        type="button"
        className="quiet"
        disabled={!used}
        onClick={() => {
          card.current = undefined
          setTills(freshTills())
          setUsed(0)
          setSaid(null)
        }}
      >
        Get a new card
      </button>
    </section>
  )
}
