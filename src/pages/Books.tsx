/** A market's books, read straight from the contract. Anyone with the link can check them. */
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import demo from '../../deployments/demo.json'
import recorded from '../../deployments/demo-activity.json'
import { unpack } from '../core/bytes.ts'
import { type Activity, type Books, deployment, explorer, readActivity, readBooks } from '../core/chain.ts'
import { dollars } from '../core/money.ts'
import { now, Problem, TxLink, useWork } from '../ui/parts.tsx'
import { useSaved } from '../ui/store.ts'
import { Top } from '../ui/top.tsx'

export interface Saved {
  at: number
  books: Books
  activity: Activity[]
}

/** The finished market's history, saved when it ran. Testnet drops events after some days. */
const history = (id: number): Activity[] => (id === demo.market ? unpack(JSON.stringify(recorded)) : [])

/** Keeps the last copy on the device, so the desk can still read it with no signal. */
export function useBooks(id: number) {
  const [saved, setSaved] = useSaved<Saved | null>(`books-${id}`, null)
  const { busy, problem, run } = useWork()
  const refresh = useCallback(
    () =>
      run('books', async () => {
        const books = await readBooks(id)
        setSaved((old) => ({ at: now(), books, activity: old?.activity ?? history(id) }))
        const activity = await readActivity(id, books)
        // Testnet forgets events after some days, so keep the ones already seen.
        setSaved((old) => {
          const seen = new Set(activity.map((a) => a.id))
          const all = [...activity, ...(old?.activity ?? history(id)).filter((a) => !seen.has(a.id))]
          return { at: now(), books, activity: all.slice(0, 300) }
        })
      }),
    [id],
  )
  const first = useRef(-1)
  useEffect(() => {
    if (first.current === id) return
    first.current = id
    refresh()
  }, [id, refresh])
  return { saved, busy: !!busy, problem, refresh }
}

export function MarketPage({ id }: { id: number }) {
  const { saved, busy, problem, refresh } = useBooks(id)
  return (
    <main className="wide">
      <Top />
      {saved ? (
        <BooksView id={id} saved={saved} busy={busy} refresh={refresh} />
      ) : (
        <p className="loading" aria-live="polite">
          {problem ? '' : `Reading market ${id} from Stellar`}
        </p>
      )}
      {problem && (
        <Problem>
          {problem}{' '}
          {saved && 'Showing the last copy saved on this device.'}
        </Problem>
      )}
    </main>
  )
}

interface Holding {
  kind: 'Purse' | 'Card'
  id: number
  deposit: bigint
  spent: bigint
  left: bigint
  cover: bigint
  expires: number
  settleBy: number
  used: string
}

export function holdings({ purses, cards }: Books): Holding[] {
  return [
    ...purses.map(({ id, purse: p }) => ({
      kind: 'Purse' as const,
      id,
      deposit: p.deposit,
      spent: p.claimed,
      left: p.deposit_left,
      cover: p.reserve_left,
      expires: Number(p.expires),
      settleBy: Number(p.settle_by),
      used: '',
    })),
    ...cards.map(({ id, card: c }) => {
      const deposit = c.per_tap * BigInt(c.taps)
      const used = c.used.toString(2).replaceAll('0', '').length
      return {
        kind: 'Card' as const,
        id,
        deposit,
        spent: deposit - c.deposit_left,
        left: c.deposit_left,
        cover: 0n,
        expires: Number(c.expires),
        settleBy: Number(c.settle_by),
        used: `${used} of ${c.taps} taps settled`,
      }
    }),
  ]
}

const sum = <T,>(list: T[], of: (x: T) => bigint) => list.reduce((n, x) => n + of(x), 0n)
const day = (t: number) => new Date(t * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
const time = (t: number) => new Date(t * 1000).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

function status(h: Holding): { text: string; tone: '' | 'bad' | 'good' } {
  if (h.spent > h.deposit) return { text: `Overspent by ${dollars(h.spent - h.deposit)}. Cover paid.`, tone: 'bad' }
  const t = now()
  if (t > h.settleBy) return { text: 'Finished. Refund ready.', tone: 'good' }
  if (t > h.expires) return { text: `Expired. Settles until ${day(h.settleBy)}.`, tone: '' }
  return { text: h.used || `Good until ${day(h.expires)}`, tone: '' }
}

export function BooksView(props: {
  id: number
  saved: Saved
  busy: boolean
  refresh: () => void
  /** Drawn beside the books at the desk. */
  aside?: ReactNode
  onClose?: (kind: Holding['kind'], id: number) => void
}) {
  const { id, saved, busy, refresh, aside, onClose } = props
  const { market, stalls } = saved.books
  const held = holdings(saved.books)
  const earned = sum(stalls, (s) => s.stall.earned)
  const unspent = sum(held, (h) => h.left)
  const most = stalls.reduce((n, s) => (s.stall.earned > n ? s.stall.earned : n), 1n)
  const [copied, setCopied] = useState(false)

  return (
    <div className="books">
      <header className="books-head">
        <div>
          <h1>{market.terms.name}</h1>
          <p>
            Market {id}. Read from Stellar {time(saved.at)}.
          </p>
        </div>
        <div className="row">
          <button type="button" onClick={refresh} disabled={busy}>
            {busy ? 'Reading Stellar' : 'Refresh'}
          </button>
          <button
            type="button"
            onClick={() => navigator.clipboard.writeText(`${location.origin}${location.pathname}#/market/${id}`).then(() => setCopied(true))}
          >
            {copied ? 'Link copied' : 'Copy public link'}
          </button>
          <button type="button" onClick={() => download(id, saved)}>
            Download CSV
          </button>
        </div>
      </header>

      <div className={aside ? 'desk-grid' : ''}>
        {aside}
        <div className="ledger">
          <Where
            parts={[
              { name: 'Paid to stalls', amount: earned, tone: 'paid' },
              { name: 'Unspent in purses and cards', amount: unspent, tone: 'unspent' },
              { name: 'Cover locked for cheats', amount: market.cover_reserved, tone: 'locked' },
              { name: 'Cover free to withdraw', amount: market.cover_free, tone: 'free' },
            ]}
          />

          <section>
            <h2>Stalls</h2>
            {stalls.length ? (
              <ul className="stall-rows">
                {stalls.map(({ id, stall }, i) => (
                  <li key={id} className={`stall-${i % 3}`}>
                    <span className="flag" aria-hidden="true" />
                    <a href={explorer('account', stall.payout)} target="_blank" rel="noreferrer">
                      {stall.name}
                    </a>
                    <span className="share">
                      <i style={{ width: `${Number((stall.earned * 100n) / most)}%` }} />
                    </span>
                    <strong>{dollars(stall.earned)}</strong>
                    {stall.owed > 0n && <em className="problem">{dollars(stall.owed)} held. The stall’s account refused it.</em>}
                  </li>
                ))}
              </ul>
            ) : (
              <p>No stalls yet. Admit the first one to start.</p>
            )}
            <p className="note">
              {stalls.length} of {market.terms.max_stalls} places taken. One purse can spend up to {dollars(market.terms.stall_cap)} at a
              stall.
            </p>
          </section>

          <section>
            <h2>Purses and cards</h2>
            {held.length ? (
              <div className="scroll" tabIndex={0} role="region" aria-label="Purses and cards">
                <table>
                  <thead>
                    <tr>
                      <th>Holder</th>
                      <th className="num">Given</th>
                      <th className="num">Spent</th>
                      <th className="num">Cover locked</th>
                      <th>State</th>
                    </tr>
                  </thead>
                  <tbody>
                    {held.map((h) => {
                      const s = status(h)
                      return (
                        <tr key={h.kind + h.id}>
                          <td>
                            {h.kind} {h.id}
                          </td>
                          <td className="num">{dollars(h.deposit)}</td>
                          <td className="num">{dollars(h.spent)}</td>
                          <td className="num">{h.kind === 'Card' ? 'None needed' : dollars(h.cover)}</td>
                          <td className={s.tone}>
                            {s.text}{' '}
                            {onClose && now() > h.settleBy && (
                              <button type="button" onClick={() => onClose(h.kind, h.id)} disabled={busy}>
                                Refund
                              </button>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p>Nobody holds money yet. Fund a purse or issue a card.</p>
            )}
          </section>

          <section>
            <h2>What happened</h2>
            {saved.activity.length ? (
              <ol className="activity">
                {saved.activity.slice(0, 40).map((a) => (
                  <li key={a.id} className={a.kind === 'overspent' ? 'bad' : ''}>
                    <time>{time(a.at)}</time>
                    <span>{tell(a, saved.books)}</span>
                    <TxLink hash={a.tx}>Transaction</TxLink>
                  </li>
                ))}
              </ol>
            ) : (
              <p>{busy ? 'Reading the last day of activity' : 'Nothing in the last day.'}</p>
            )}
          </section>
          <p className="note">
            Every figure comes from{' '}
            <a href={explorer('contract', deployment.notch)} target="_blank" rel="noreferrer">
              the contract on Stellar testnet
            </a>
            , not from a Notch server. There isn’t one.
          </p>
        </div>
      </div>
    </div>
  )
}

/** Where every dollar in the market is right now. */
function Where({ parts }: { parts: { name: string; amount: bigint; tone: string }[] }) {
  const total = sum(parts, (p) => p.amount)
  return (
    <section className="where" aria-label="Where the money is">
      <h2>{dollars(total)} in this market</h2>
      <div className="beam" aria-hidden="true">
        {parts.map((p) => p.amount > 0n && <i key={p.name} className={p.tone} style={{ flexGrow: Number((p.amount * 1000n) / (total || 1n)) }} />)}
      </div>
      <dl>
        {parts.map((p) => (
          <div key={p.name}>
            <dt>
              <i className={p.tone} aria-hidden="true" />
              {p.name}
            </dt>
            <dd>{dollars(p.amount)}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

function tell({ kind, data: d }: Activity, books: Books): string {
  const stall = books.stalls.find((s) => s.id === Number(d.stall))?.stall.name ?? `stall ${d.stall}`
  const money = (key: string) => dollars(BigInt(d[key] ?? 0))
  switch (kind) {
    case 'market_created':
      return 'The market opened'
    case 'stall_admitted':
      return `${stall} joined`
    case 'purse_opened':
      return `Purse ${d.purse} opened with ${money('deposit')}, backed by ${money('reserve')} of cover`
    case 'card_issued':
      return `Card ${d.card} issued with ${money('deposit')}`
    case 'settled':
      return `${stall} was paid ${money('amount')} from purse ${d.purse}`
    case 'tap_settled':
      return `${stall} was paid ${money('amount')} from card ${d.card}`
    case 'overspent':
      return `Purse ${d.purse} spent more than it held. Cover paid ${money('covered')}`
    case 'purse_closed':
      return `Purse ${d.purse} closed and ${money('refund')} went back`
    default:
      return `Card ${d.card} closed and ${money('refund')} went back`
  }
}

function download(id: number, { books, activity }: Saved) {
  const plain = (n: bigint) => dollars(n).replace(/[$,]/g, '')
  // A leading = + - or @ would run as a formula when a spreadsheet opens the file.
  const cell = (v: string | number) => `"${String(v).replace(/^[=+\-@]/, "'$&").replaceAll('"', '""')}"`
  const rows: (string | number)[][] = [
    ['Type', 'Number', 'Name', 'Given', 'Earned or spent', 'Left', 'Transaction'],
    ...books.stalls.map((s) => ['Stall', s.id, s.stall.name, '', plain(s.stall.earned), '', '']),
    ...holdings(books).map((h) => [h.kind, h.id, '', plain(h.deposit), plain(h.spent), plain(h.left), '']),
    ...activity.map((a) => ['Activity', new Date(a.at * 1000).toISOString(), tell(a, books), '', '', '', a.tx]),
  ]
  const url = URL.createObjectURL(new Blob([rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `notch-market-${id}.csv`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
