/** One role per device. Devices share nothing except the codes they show each other. */
import { Keypair } from '@stellar/stellar-sdk'
import { type ReactNode, useState } from 'react'
import type { Bytes } from '../core/bytes.ts'
import * as chain from '../core/chain.ts'
import { readTap, securityKey, type Tap } from '../core/card.ts'
import type { Code } from '../core/code.ts'
import { dollars, parseDollars } from '../core/money.ts'
import { createKey, type Note, signNote } from '../core/note.ts'
import { balance, newPhone, pay, type Phone, type Request } from '../core/phone.ts'
import {
  accept,
  acceptTap,
  markSettled,
  markTapsSettled,
  mergeNotes,
  mergeTaps,
  newTill,
  takings,
  tapsUsed,
  type Till,
  TillRefused,
  unsettled,
  unsettledTaps,
} from '../core/till.ts'
import { useOnline } from '../ui/network.ts'
import { now, Problem, Scan, Show, ShowAll, Stick, TxLink, useWork } from '../ui/parts.tsx'
import { loadKey, saveKey, useSaved } from '../ui/store.ts'

/** A code that a phone camera reads easily holds about this many. */
const codesFor = (notes: Note[], taps: Tap[]): Code[] => [
  ...chunks(notes, 10).map((notes) => ({ kind: 'notes', notes }) as const),
  ...chunks(taps, 4).map((taps) => ({ kind: 'taps', taps }) as const),
]
const chunks = <T,>(list: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size))

/** One transaction's worth of notes, then of taps. Anything left over stays waiting. */
async function settleSome(payer: Keypair, notes: Note[], taps: Tap[]) {
  const a = notes.length ? await chain.settle(payer, notes.slice(0, chain.BATCH)) : null
  const b = taps.length ? await chain.settleTaps(payer, taps.slice(0, chain.BATCH)) : null
  return { notes: a?.settled ?? [], taps: b?.settled ?? [], hash: b?.hash ?? a?.hash ?? null }
}

function Device({ title, children }: { title: string; children: ReactNode }) {
  const online = useOnline()
  return (
    <main className="device">
      <header>
        <a href="#/">Notch</a>
        <span>{online ? 'Network on' : 'Network off'}</span>
      </header>
      <h1>{title}</h1>
      {children}
    </main>
  )
}

const Amount = ({ label, button, disabled, onAmount }: { label: string; button: string; disabled?: boolean; onAmount: (n: bigint) => void }) => {
  const [text, setText] = useState('')
  const amount = parseDollars(text)
  return (
    <form
      className="amount"
      onSubmit={(e) => {
        e.preventDefault()
        if (amount) {
          onAmount(amount)
          setText('')
        }
      }}
    >
      <label>
        {label}
        <input inputMode="decimal" placeholder="4.50" value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <button type="submit" className="main" disabled={disabled || !amount}>
        {button}
      </button>
    </form>
  )
}

// -------------------------------------------------------------------- purse

export function Purse() {
  const [publicKey, setPublicKey] = useSaved<Bytes | null>('purse-key', null)
  const [phone, setPhone] = useSaved<Phone | null>('purse', null)
  const [asked, setAsked] = useState<Request | null>(null)
  const [note, setNote] = useSaved<Note | null>('purse-note', null)
  const { busy, problem, run } = useWork()

  if (!publicKey)
    return (
      <Device title="Your purse">
        <p>This phone makes its own key. It never leaves the phone.</p>
        <button
          type="button"
          className="main"
          disabled={!!busy}
          onClick={() =>
            run('key', async () => {
              const key = await createKey()
              await saveKey('purse', key.pair.privateKey)
              setPublicKey(key.publicKey)
            })
          }
        >
          Make my purse
        </button>
        {problem && <Problem>{problem}</Problem>}
      </Device>
    )

  if (!phone)
    return (
      <Device title="Your purse">
        <Show code={{ kind: 'key', publicKey }} label="Show this to the market desk" />
        <Scan
          kind="purse"
          label="Scan the desk’s code"
          onCode={({ market, purse }) =>
            run('load', async () => {
              const [p, stalls] = await Promise.all([chain.readPurse(purse), chain.readStalls(market)])
              if (p.key.some((b, i) => b !== publicKey[i])) throw new Error('That purse belongs to another phone.')
              setPhone(
                newPhone(
                  { id: purse, deposit: p.deposit, limit: p.limit, expires: Number(p.expires) },
                  stalls.map((s) => ({ id: s.id, name: s.stall.name })),
                ),
              )
            })
          }
        />
        {problem && <Problem>{problem}</Problem>}
      </Device>
    )

  const stallName = (id: number) => phone.stalls.find((s) => s.id === id)?.name ?? `Stall ${id}`
  return (
    <Device title={dollars(balance(phone))}>
      <p>
        Left in purse {phone.purse.id}. Good until {new Date(phone.purse.expires * 1000).toLocaleDateString()}.
      </p>
      {note ? (
        <>
          <Show code={{ kind: 'notes', notes: [note] }} label={`Show this to ${stallName(note.stall)}`} />
          <button type="button" className="main" onClick={() => setNote(null)}>
            The till has it
          </button>
        </>
      ) : asked ? (
        <div className="ask">
          <p>
            Pay <strong>{stallName(asked.stall)}</strong> {dollars(asked.amount)}?
          </p>
          <button
            type="button"
            className="main"
            disabled={!!busy}
            onClick={() =>
              run('pay', async () => {
                const key = await loadKey('purse')
                if (!key) throw new Error('This phone’s key is gone. Ask the desk for a new purse.')
                const paid = pay(phone, asked, now())
                const signed = await signNote(chain.CONTRACT, key, paid.note)
                setPhone(paid.phone)
                setNote(signed)
                setAsked(null)
              })
            }
          >
            Pay {dollars(asked.amount)}
          </button>
          <button type="button" className="quiet" onClick={() => setAsked(null)}>
            Cancel
          </button>
        </div>
      ) : (
        <Scan kind="request" label="Scan a till to pay" onCode={({ request }) => setAsked(request)} />
      )}
      {problem && <Problem>{problem}</Problem>}
      <ul className="halves">
        {phone.stalls
          .filter((s) => phone.totals[s.id])
          .map((s) => (
            <li key={s.id}>
              <span>
                {s.name}, {dollars(phone.totals[s.id]!)}
              </span>
              <Stick total={phone.totals[s.id]!} half="top" />
            </li>
          ))}
      </ul>
    </Device>
  )
}

// --------------------------------------------------------------------- till

export function TillPage() {
  const [owner, setOwner] = useSaved<{ secret: string; name: string } | null>('till-owner', null)
  const [till, setTill] = useSaved<Till | null>('till', null)
  const [name, setName] = useState('')
  const [asked, setAsked] = useSaved<Request | null>('till-asked', null)
  const [last, setLast] = useState('')
  const [tx, setTx] = useState<string | null>(null)
  const [handing, setHanding] = useState(false)
  const [number, setNumber] = useState('')
  const online = useOnline()
  const { busy, problem, run } = useWork()

  if (!owner)
    return (
      <Device title="Your till">
        <form
          className="amount"
          onSubmit={(e) => {
            e.preventDefault()
            run('account', async () => setOwner({ secret: (await chain.newFundedAccount()).secret(), name: name.trim() }))
          }}
        >
          <label>
            Stall name
            <input value={name} maxLength={32} onChange={(e) => setName(e.target.value)} placeholder="Amina bread" />
          </label>
          <button type="submit" className="main" disabled={!name.trim() || !!busy}>
            {busy ? 'Creating a testnet account' : 'Set up this till'}
          </button>
        </form>
        {problem && <Problem>{problem}</Problem>}
      </Device>
    )

  const account = Keypair.fromSecret(owner.secret)
  if (!till)
    return (
      <Device title={owner.name}>
        <Show code={{ kind: 'payout', address: account.publicKey(), name: owner.name }} label="Show this to the market desk" />
        <Scan
          kind="stall"
          label="Scan the desk’s code"
          onCode={({ market, stall }) =>
            run('join', async () => {
              const [row, snapshot] = await Promise.all([chain.readStall(stall), chain.takeSnapshot(market, now())])
              if (row.payout !== account.publicKey()) throw new Error('That code is for another stall.')
              setTill(newTill(stall, snapshot))
            })
          }
        />
        {problem && <Problem>{problem}</Problem>}
      </Device>
    )

  const waiting = unsettled(till)
  const waitingTaps = unsettledTaps(till)
  const count = waiting.length + waitingTaps.length
  return (
    <Device title={owner.name}>
      <Stick total={takings(till)} half="bottom" />
      <p>
        {dollars(takings(till))} taken. {count ? `${count} signed ${count === 1 ? 'payment' : 'payments'} still to settle.` : 'Nothing waiting to settle.'}
      </p>
      {last && !asked && <p className="good">{last}</p>}
      {asked ? (
        <>
          <Show code={{ kind: 'request', request: asked }} label={`Ask the shopper to scan this and pay ${dollars(asked.amount)}`} />
          <Scan
            kind="notes"
            label="Scan the shopper’s payment"
            onCode={({ notes }) =>
              run('accept', async () => {
                try {
                  setTill(await accept(till, chain.CONTRACT, notes[0]!, asked.amount, now()))
                  setLast(`${dollars(asked.amount)} from purse ${notes[0]!.purse}. Hand over the goods.`)
                  setAsked(null)
                } catch (e) {
                  const retry = (e as { retry?: Request }).retry
                  if (retry) setAsked(retry)
                  throw e
                }
              })
            }
          />
          {till.snapshot.cards.length > 0 && (
            <form
              className="amount"
              onSubmit={(e) => {
                e.preventDefault()
                run('tap', async () => {
                  const card = till.snapshot.cards.find((c) => c.id === Number(number))
                  if (!card) throw new TillRefused('unknown-card')
                  const tap = await readTap(securityKey, chain.CONTRACT, card, till.stall, asked.amount)
                  setTill(await acceptTap(till, chain.CONTRACT, tap, now()))
                  setLast(`${dollars(asked.amount)} from card ${card.id}, tap ${tapsUsed(card, tap)} of ${card.taps}. Hand over the goods.`)
                  setAsked(null)
                  setNumber('')
                })
              }}
            >
              <label>
                Or take a tap card. Number on the card
                <input inputMode="numeric" value={number} onChange={(e) => setNumber(e.target.value)} />
              </label>
              <button type="submit" disabled={!number || !!busy}>
                {busy === 'tap' ? 'Hold the card to this phone' : 'Read the card'}
              </button>
            </form>
          )}
          <button type="button" className="quiet" onClick={() => setAsked(null)}>
            Cancel sale
          </button>
        </>
      ) : (
        <Amount label="Price" button="Ask for payment" onAmount={(amount) => setAsked({ stall: till.stall, amount })} />
      )}
      {problem && <Problem>{problem}</Problem>}
      <div className="row">
        <button
          type="button"
          disabled={!online || !count || !!busy}
          onClick={() =>
            run('settle', async () => {
              const sent = await settleSome(account, waiting, waitingTaps)
              setTill((t) => t && markTapsSettled(markSettled(t, sent.notes), sent.taps))
              setTx(sent.hash)
            })
          }
        >
          {busy === 'settle' ? 'Settling' : 'Settle now'}
        </button>
        <button type="button" disabled={!count} onClick={() => setHanding(!handing)}>
          {handing ? 'Hide courier code' : 'Give to a courier'}
        </button>
        <button
          type="button"
          disabled={!online || !!busy}
          onClick={() =>
            run('list', async () => {
              const snapshot = await chain.takeSnapshot(till.snapshot.market, now())
              setTill((t) => t && { ...t, snapshot })
            })
          }
        >
          Update list ({till.snapshot.purses.length} purses, {till.snapshot.cards.length} cards)
        </button>
      </div>
      {tx && (
        <p className="good">
          Settled. <TxLink hash={tx}>See it on Stellar</TxLink>
        </p>
      )}
      {handing && count > 0 && (
        <ShowAll codes={codesFor(waiting, waitingTaps)} label="Let the courier scan this. Keep your own copy until it settles." />
      )}
    </Device>
  )
}

// ------------------------------------------------------------------ courier

export function Courier() {
  const [notes, setNotes] = useSaved<Note[]>('courier', [])
  const [taps, setTaps] = useSaved<Tap[]>('courier-taps', [])
  const [tx, setTx] = useState<string | null>(null)
  const online = useOnline()
  const { busy, problem, run } = useWork()
  return (
    <Device title="Courier">
      <p>Carry signed payments to somewhere with signal. You cannot take the money: each one pays only the stall named in it.</p>
      <Scan
        kind={['notes', 'taps'] as const}
        label="Scan a till’s courier code"
        onCode={(c) => (c.kind === 'notes' ? setNotes((old) => mergeNotes(old, c.notes)) : setTaps((old) => mergeTaps(old, c.taps)))}
      />
      <p>
        Payments carried: {notes.length + taps.length}. Stalls they pay: {new Set([...notes, ...taps].map((n) => n.stall)).size}.
      </p>
      <button
        type="button"
        className="main"
        disabled={!online || !(notes.length + taps.length) || !!busy}
        onClick={() =>
          run('settle', async () => {
            const payer = Keypair.random()
            await chain.fund(payer.publicKey())
            // Forged ones are dropped with the batch they came in.
            await settleSome(payer, notes, taps).then((sent) => setTx(sent.hash))
            setNotes((all) => all.slice(chain.BATCH))
            setTaps((all) => all.slice(chain.BATCH))
          })
        }
      >
        {busy ? 'Settling on Stellar' : 'Settle them all'}
      </button>
      {problem && <Problem>{problem}</Problem>}
      {tx && (
        <p className="good">
          Settled. <TxLink hash={tx}>See it on Stellar</TxLink>
        </p>
      )}
    </Device>
  )
}
