/** The organiser's dashboard: the market's books, with the drawer of things only the desk can do. */
import { Keypair } from '@stellar/stellar-sdk'
import { type FormEvent, type ReactNode, useState } from 'react'
import demo from '../../deployments/demo.json'
import { enrollSecurityKey } from '../core/card.ts'
import * as chain from '../core/chain.ts'
import type { Code } from '../core/code.ts'
import { dollars, parseDollars } from '../core/money.ts'
import { now, Problem, Scan, Show, useWork } from '../ui/parts.tsx'
import { useSaved } from '../ui/store.ts'
import { Top } from '../ui/top.tsx'
import { BooksView, useBooks } from './Books.tsx'

const DAY = 86_400
const GOOD_FOR = 7 * DAY

interface DeskKeys {
  secret: string
  markets: number[]
  open: number
}

export function Desk() {
  const [desk, setDesk] = useSaved<DeskKeys | null>('desk-keys', null)
  const [adding, setAdding] = useState(false)
  if (!desk || adding)
    return (
      <main className="wide">
        <Top />
        <OpenMarket
          secret={desk?.secret}
          onCancel={desk ? () => setAdding(false) : undefined}
          onOpen={(secret, market) => {
            setDesk((d) => ({ secret, markets: [...(d?.markets ?? []), market], open: market }))
            setAdding(false)
          }}
        />
      </main>
    )
  return (
    <main className="wide">
      <Top />
      <Dashboard
        key={desk.open}
        desk={desk}
        picker={
          <div className="picker">
            {desk.markets.length > 1 && (
              <label>
                Market
                <select value={desk.open} onChange={(e) => setDesk({ ...desk, open: Number(e.target.value) })}>
                  {desk.markets.map((m) => (
                    <option key={m} value={m}>
                      Market {m}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button type="button" className="quiet" onClick={() => setAdding(true)}>
              Open another market
            </button>
          </div>
        }
      />
    </main>
  )
}

function OpenMarket(props: { secret?: string; onCancel?: () => void; onOpen: (secret: string, market: number) => void }) {
  const [form, setForm] = useState({ name: '', stalls: '10', cap: '10', cover: '400' })
  const { busy, problem, run } = useWork()
  const cap = parseDollars(form.cap)
  const cover = parseDollars(form.cover)
  const stalls = Number(form.stalls)
  const good = !!form.name.trim() && !!cap && !!cover && Number.isInteger(stalls) && stalls >= 1 && stalls <= 500
  const field = (key: keyof typeof form, label: string, hint: string, numeric = true) => (
    <label>
      {label}
      <input
        value={form[key]}
        inputMode={numeric ? 'decimal' : 'text'}
        maxLength={32}
        placeholder={key === 'name' ? 'Harbour market' : undefined}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
      />
      <small>{hint}</small>
    </label>
  )
  return (
    <div className="setup">
      <div>
        <h1>Open a market</h1>
        <p>
          The desk admits stalls, hands out money and locks the cover that protects them. These rules cannot change after the market
          opens, so every stall can rely on them offline.
        </p>
        <p>
          <a href={`#/market/${demo.market}`}>See what the dashboard looks like on a finished market</a>
        </p>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          run('open', async () => {
            const operator = props.secret ? Keypair.fromSecret(props.secret) : await chain.newFundedAccount()
            const terms = { name: form.name.trim(), max_stalls: stalls, stall_cap: cap!, grace: BigInt(GOOD_FOR) }
            const { result } = await chain.createMarket(operator, terms, [], cover!)
            props.onOpen(operator.secret(), result)
          })
        }}
      >
        {field('name', 'Market name', 'Stalls and shoppers see this.', false)}
        {field('stalls', 'Most stalls it will ever have', 'Cover is worked out from this number.')}
        {field('cap', 'Most a purse can spend at one stall', 'Lower limits need less cover.')}
        {field('cover', 'Cover to put in now', 'Test dollars. A new desk gets $1,000 to play with.')}
        <button type="submit" className="main" disabled={!!busy || !good}>
          {busy ? 'Opening on Stellar' : 'Open market'}
        </button>
        {props.onCancel && (
          <button type="button" className="quiet" onClick={props.onCancel}>
            Cancel
          </button>
        )}
        {problem && <Problem>{problem}</Problem>}
      </form>
    </div>
  )
}

const DRAWERS = ['Admit a stall', 'Fund a purse', 'Issue a tap card', 'Add cover', 'Take back cover'] as const
type Drawer = (typeof DRAWERS)[number]

function Dashboard({ desk, picker }: { desk: DeskKeys; picker: ReactNode }) {
  const id = desk.open
  const { saved, busy: reading, problem: readProblem, refresh } = useBooks(id)
  const [drawer, setDrawer] = useState<Drawer | null>(null)
  const [code, setCode] = useState<{ code: Code; label: string } | null>(null)
  const [done, setDone] = useState('')
  const [deposit, setDeposit] = useState('20')
  const [taps, setTaps] = useState('10')
  const [perTap, setPerTap] = useState('5')
  const [cover, setCover] = useState('100')
  const { busy, problem, setProblem, run } = useWork()
  const operator = Keypair.fromSecret(desk.secret)

  /** Do one thing on Stellar, say what changed, then read the books again. */
  const act = (label: string, work: () => Promise<string>) =>
    run(label, async () => {
      setDone('')
      setDone(await work())
      void refresh()
    })

  const amount = parseDollars(deposit)
  const tapLimit = parseDollars(perTap)
  const tapCount = Number(taps)
  const goodCard = !!tapLimit && Number.isInteger(tapCount) && tapCount >= 1 && tapCount <= 128
  const coverAmount = parseDollars(cover)
  const market = saved?.books.market
  const limit = amount && market ? (amount < market.terms.stall_cap ? amount : market.terms.stall_cap) : 0n
  const worst = market ? limit * BigInt(market.terms.max_stalls) : 0n
  const needs = amount && worst > amount ? worst - amount : 0n

  const text = (label: string, value: string, set: (v: string) => void) => (
    <label>
      {label}
      <input inputMode="decimal" value={value} onChange={(e) => set(e.target.value)} />
    </label>
  )
  const form = (onSubmit: () => void, children: ReactNode) => (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault()
        onSubmit()
      }}
    >
      {children}
    </form>
  )

  const inside = (d: Drawer) => {
    switch (d) {
      case 'Admit a stall':
        return (
          <>
            <p>
              On the stall’s phone, open <a href="#/till">Till</a> and set its name. Then scan the code it shows.
            </p>
            <Scan
              kind="payout"
              label="Scan a till"
              onCode={({ address, name }) =>
                act('stall', async () => {
                  const { result } = await chain.admitStall(operator, id, { payout: address, name })
                  setCode({ code: { kind: 'stall', market: id, stall: result }, label: `${name}, scan this on your till` })
                  return `${name} joined the market.`
                })
              }
            />
          </>
        )
      case 'Fund a purse':
        return (
          <>
            <p>
              On the shopper’s phone, open <a href="#/purse">Purse</a>. Then scan the code it shows.
            </p>
            {text('Amount', deposit, setDeposit)}
            {amount && market && (
              <p className={needs > market.cover_free ? 'problem' : 'note'}>
                {needs === 0n ? 'Needs no cover.' : `Locks ${dollars(needs)} of cover. ${dollars(market.cover_free)} is free.`}
              </p>
            )}
            <Scan
              kind="key"
              label="Scan a shopper’s phone"
              onCode={({ publicKey }) =>
                act('purse', async () => {
                  if (!amount) throw new Error('Enter an amount above zero.')
                  const { result } = await chain.openPurses(operator, id, [{ key: publicKey, deposit: amount }], now() + GOOD_FOR)
                  setCode({ code: { kind: 'purse', market: id, purse: result[0]! }, label: 'Scan this on the shopper’s phone' })
                  return `Purse ${result[0]} holds ${dollars(amount)}.`
                })
              }
            />
          </>
        )
      case 'Issue a tap card':
        return form(
          () =>
            act('card', async () => {
              const key = await enrollSecurityKey()
              const { result } = await chain.issueCards(operator, id, [{ ...key, taps: tapCount, perTap: tapLimit! }], now() + GOOD_FOR)
              return `Card ${result[0]} is ready: ${tapCount} taps of up to ${dollars(tapLimit!)}. Write its number on it, then update the list on each till.`
            }),
          <>
            <p>Use a FIDO2 security key from your own stock, by USB or NFC. It locks no cover, because the chip cannot spend a tap twice.</p>
            {text('Taps', taps, setTaps)}
            {text('Most per tap', perTap, setPerTap)}
            {goodCard && <p className="note">Puts {dollars(tapLimit * BigInt(tapCount))} on the card.</p>}
            <button type="submit" className="main" disabled={!!busy || !goodCard}>
              {busy === 'card' ? 'Touch the key each time it blinks' : 'Set up a key as a card'}
            </button>
          </>,
        )
      case 'Add cover':
        return form(
          () =>
            act('cover', async () => {
              await chain.fundCover(operator, id, coverAmount!)
              return `${dollars(coverAmount!)} of cover added.`
            }),
          <>
            <p>Cover is what pays stalls when a phone spends the same money twice. What is not locked can be taken back.</p>
            {text('Amount', cover, setCover)}
            <button type="submit" className="main" disabled={!!busy || !coverAmount}>
              Add cover
            </button>
            <button
              type="button"
              disabled={!!busy}
              onClick={() => act('drip', async () => `${dollars((await chain.drip(operator)).result)} of test dollars added to the desk.`)}
            >
              Get more test dollars
            </button>
          </>,
        )
      case 'Take back cover':
        return form(
          () =>
            act('withdraw', async () => {
              await chain.withdrawCover(operator, id, coverAmount!)
              return `${dollars(coverAmount!)} went back to the desk.`
            }),
          <>
            <p>{market && `${dollars(market.cover_free)} is free. The rest protects open purses, so the contract will not release it.`}</p>
            {text('Amount', cover, setCover)}
            <button type="submit" className="main" disabled={!!busy || !coverAmount || (market && coverAmount > market.cover_free)}>
              Take back cover
            </button>
          </>,
        )
    }
  }

  const aside = (
    <aside className="drawers" aria-label="Desk">
      {picker}
      {code ? (
        <div className="drawer-body">
          <Show code={code.code} label={code.label} />
          <button type="button" className="main" onClick={() => setCode(null)}>
            Done
          </button>
        </div>
      ) : (
        DRAWERS.map((d) => (
          <div key={d} className="drawer">
            <button
              type="button"
              aria-expanded={drawer === d}
              onClick={() => {
                setDrawer(drawer === d ? null : d)
                setProblem('')
                setDone('')
              }}
            >
              {d}
            </button>
            {drawer === d && <div className="drawer-body">{inside(d)}</div>}
          </div>
        ))
      )}
      <div aria-live="polite">
        {busy && busy !== 'card' && <p>Waiting for Stellar</p>}
        {done && <p className="good">{done}</p>}
      </div>
      {problem && <Problem>{problem}</Problem>}
    </aside>
  )

  if (!saved) return readProblem ? <Problem>{readProblem}</Problem> : <p className="loading">Reading market {id} from Stellar</p>
  return (
    <>
      <BooksView
        id={id}
        saved={saved}
        busy={reading || !!busy}
        refresh={refresh}
        aside={aside}
        onClose={(kind, n) =>
          act('close', async () => {
            const { result } = await (kind === 'Purse' ? chain.closePurse : chain.closeCard)(operator, n)
            return `${kind} ${n} closed. ${dollars(result)} came back.`
          })
        }
      />
      {readProblem && <Problem>{readProblem} Showing the last copy saved on this device.</Problem>}
    </>
  )
}
