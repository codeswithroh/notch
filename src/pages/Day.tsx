/** A whole market on one screen, with real keys, real codes and real testnet settlement. */
import { Keypair } from '@stellar/stellar-sdk'
import { useRef, useState } from 'react'
import { countOf, enrollSecurityKey, practiceCard, readTap, type SavedCard, securityKey } from '../core/card.ts'
import * as chain from '../core/chain.ts'
import { dollars, UNIT } from '../core/money.ts'
import { createKey, signNote } from '../core/note.ts'
import { balance, newPhone, pay, type Phone, type Request, spent } from '../core/phone.ts'
import {
  accept,
  acceptTap,
  markSettled,
  markTapsSettled,
  mergeNotes,
  newTill,
  takings,
  type Till,
  TillRefused,
  unsettled,
  unsettledTaps,
} from '../core/till.ts'
import { requestsWhileOff, setNetwork, useOnline } from '../ui/network.ts'
import { CardFace, now, Problem, Qr, Stick, throughTheCamera, TxLink, useWork } from '../ui/parts.tsx'
import { loadKey, saveKey, useSaved } from '../ui/store.ts'

const usd = (n: number) => BigInt(Math.round(n * 100)) * (UNIT / 100n)
const DEPOSIT = usd(20)
const KEY = 'day'
const CARD_KEY = 'day-card'
const TAPS = 3
const PER_TAP = usd(5)

const STALLS = [
  { name: 'Amina bread', goods: [['Flatbread', usd(2.5)], ['Week of loaves', usd(12)]] },
  { name: 'Tariq fruit', goods: [['Oranges', usd(4)], ['Crate of dates', usd(15)]] },
  { name: 'Nour medicine', goods: [['Bandages', usd(3.5)], ['Antibiotics', usd(18)]] },
] as const
const COVER = DEPOSIT * BigInt(STALLS.length) - DEPOSIT

interface DayCard {
  saved: SavedCard
  /** False for the practice card, whose chip is simulated in this page. */
  real: boolean
  /** The last count the card showed. */
  count: number
  refused: boolean
}

interface Open {
  market: number
  /** Play-money testnet accounts made for this page. */
  operator: string
  courier: string
  card: DayCard
  tender: 'phone' | 'card'
  phone: Phone
  morning: Phone
  tills: Till[]
  txs: { market: string; purse: string; card: string; settle?: string; settleTaps?: string }
  restored: boolean
  wentOffline: boolean
  /** Filled in from the contract after settling. */
  paid?: { stalls: bigint[]; claimed: bigint; covered: bigint; cardSpent: bigint }
}

export function Day() {
  const [day, setDay] = useSaved<Open | null>('day', null)
  const [steps, setSteps] = useState<string[]>([])
  const { busy, problem, run } = useWork()

  const open = () =>
    run('open', async () => {
      const step = (text: string) => setSteps((s) => [...s, text])
      setSteps(['Creating accounts for the desk and three stalls'])
      const courier = Keypair.random()
      const [operator, ...owners] = await Promise.all([0, ...STALLS].map(() => chain.newFundedAccount()))
      await chain.fund(courier.publicKey())

      step(`Opening the market with ${dollars(COVER)} of cover`)
      const { result: market, hash: marketTx } = await chain.createMarket(
        operator!,
        { name: 'Harbour market', max_stalls: STALLS.length, stall_cap: DEPOSIT, grace: 7n * 86_400n },
        owners.map((o, i) => ({ payout: o.publicKey(), name: STALLS[i]!.name })),
        COVER,
      )

      step(`Putting ${dollars(DEPOSIT)} in a purse for the phone’s key`)
      const key = await createKey()
      await saveKey(KEY, key.pair.privateKey)
      const expires = now() + 7 * 86_400
      const { result: ids, hash: purseTx } = await chain.openPurses(
        operator!,
        market,
        [{ key: key.publicKey, deposit: DEPOSIT }],
        expires,
      )

      step(`Issuing a tap card with ${TAPS} taps of up to ${dollars(PER_TAP)}`)
      const chip = await createKey()
      await saveKey(CARD_KEY, chip.pair.privateKey)
      const blank = { key: chip.publicKey, credential: crypto.getRandomValues(new Uint8Array(32)), start: 0, taps: TAPS, perTap: PER_TAP }
      const { hash: cardTx } = await chain.issueCards(operator!, market, [blank], expires)

      step('Saving the purse and card list to each till')
      const [stalls, snapshot] = await Promise.all([chain.readStalls(market), chain.takeSnapshot(market, now())])
      const phone = newPhone(
        { id: ids[0]!, deposit: DEPOSIT, limit: DEPOSIT, expires },
        stalls.map((s) => ({ id: s.id, name: s.stall.name })),
      )
      setDay({
        market,
        operator: operator!.secret(),
        courier: courier.secret(),
        card: { saved: snapshot.cards[0]!, real: false, count: 0, refused: false },
        tender: 'phone',
        phone,
        morning: phone,
        tills: stalls.map((s) => newTill(s.id, snapshot)),
        txs: { market: marketTx!, purse: purseTx!, card: cardTx! },
        restored: false,
        wentOffline: false,
      })
    })

  if (!day)
    return (
      <div className="gate">
        <button type="button" className="main big" onClick={open} disabled={!!busy}>
          {busy ? 'Opening the market' : 'Open a test market'}
        </button>
        {busy ? (
          <ol className="steps" aria-live="polite">
            {steps.map((s, i) => (
              <li key={s} className={i === steps.length - 1 ? 'doing' : 'done'}>
                {s}
              </li>
            ))}
          </ol>
        ) : (
          <p>Takes about 30 seconds on Stellar testnet. No wallet or sign-up.</p>
        )}
        {problem && <Problem>{problem}</Problem>}
      </div>
    )
  return <Market day={day} setDay={setDay} />
}

function Market({ day, setDay }: { day: Open; setDay: (d: Open | null | ((d: Open | null) => Open | null)) => void }) {
  const online = useOnline()
  const [asked, setAsked] = useState<Request | null>(null)
  const { busy, problem, setProblem, run } = useWork()
  const phone = useRef<HTMLDivElement>(null)
  const update = (change: Partial<Open>) => setDay((d) => d && { ...d, ...change })

  const waiting = mergeNotes(...day.tills.map(unsettled))
  const waitingTaps = day.tills.flatMap(unsettledTaps)
  const count = waiting.length + waitingTaps.length
  const byPhone = day.tills.reduce((sum, t) => sum + Object.values(t.notes).reduce((n, note) => n + note.total, 0n), 0n)
  const { card } = day
  const used = card.count - card.saved.start
  const settled = !!day.paid
  const sales = day.tills.reduce((n, t) => n + t.sales.length, 0)
  const askedStall = asked && day.phone.stalls.find((s) => s.id === asked.stall)

  const flip = () => {
    setProblem('')
    if (online && navigator.onLine) {
      setNetwork(false)
      update({ wentOffline: true })
    } else setNetwork(true)
  }

  const confirm = () =>
    run('pay', async () => {
      const at = day.tills.findIndex((t) => t.stall === asked!.stall)
      const key = await loadKey(KEY)
      if (!key) throw new Error('This phone’s key is gone. Start a new day.')
      const request = throughTheCamera({ kind: 'request', request: asked! })
      if (request.kind !== 'request') return
      const paid = pay(day.phone, request.request, now())
      const shown = throughTheCamera({ kind: 'notes', notes: [await signNote(chain.CONTRACT, key, paid.note)] })
      if (shown.kind !== 'notes') return
      let till: Till
      try {
        till = await accept(day.tills[at]!, chain.CONTRACT, shown.notes[0]!, request.request.amount, now())
      } catch (e) {
        // The till shows a catch-up code when the phone and till disagree.
        const retry = (e as { retry?: Request }).retry
        if (retry) setAsked(retry)
        throw e
      }
      update({ phone: paid.phone, tills: day.tills.map((t, i) => (i === at ? till : t)) })
      setAsked(null)
    })

  const charge = (at: number, amount: bigint) =>
    run('tap', async () => {
      const key = card.real ? null : await loadKey(CARD_KEY)
      if (!card.real && !key) throw new Error('The practice card is gone. Start a new day.')
      const seen = (count: number, refused = card.refused) =>
        setDay((d) => d && { ...d, card: { ...d.card, count, refused } })
      const reader = key ? practiceCard(key, { count: card.count }, seen) : securityKey
      const till = day.tills[at]!
      const tap = await readTap(reader, chain.CONTRACT, card.saved, till.stall, amount)
      seen(countOf(tap))
      try {
        const next = await acceptTap(till, chain.CONTRACT, tap, now())
        setDay((d) => d && { ...d, tills: d.tills.map((t, i) => (i === at ? next : t)) })
      } catch (e) {
        if (e instanceof TillRefused && e.reason === 'card-empty') seen(countOf(tap), true)
        throw e
      }
    })

  const useRealKey = () =>
    run('enroll', async () => {
      const key = await enrollSecurityKey()
      const issued = await chain.issueCards(
        Keypair.fromSecret(day.operator),
        day.market,
        [{ ...key, taps: TAPS, perTap: PER_TAP }],
        day.phone.purse.expires,
      )
      const snapshot = await chain.takeSnapshot(day.market, now())
      const saved = snapshot.cards.find((c) => c.id === issued.result[0])!
      setDay(
        (d) =>
          d && {
            ...d,
            card: { saved, real: true, count: saved.start, refused: false },
            tills: d.tills.map((t) => ({ ...t, snapshot })),
            txs: { ...d.txs, card: issued.hash! },
          },
      )
    })

  const settle = () =>
    run('settle', async () => {
      const courier = Keypair.fromSecret(day.courier)
      const sent = waiting.length ? await chain.settle(courier, waiting) : null
      const sentTaps = waitingTaps.length ? await chain.settleTaps(courier, waitingTaps) : null
      const [stalls, purse] = await Promise.all([chain.readStalls(day.market), chain.readPurse(day.phone.purse.id)])
      update({
        tills: day.tills.map((t) => markTapsSettled(markSettled(t, sent?.settled ?? []), sentTaps?.settled ?? [])),
        txs: { ...day.txs, settle: sent?.hash ?? day.txs.settle, settleTaps: sentTaps?.hash ?? day.txs.settleTaps },
        paid: {
          stalls: stalls.map((s) => s.stall.earned),
          claimed: purse.claimed,
          covered: purse.claimed > purse.deposit ? purse.claimed - purse.deposit : 0n,
          cardSpent: waitingTaps.reduce((sum, t) => sum + t.amount, 0n),
        },
      })
    })

  const next = settled
    ? 'Settled. Open the transaction below to check it on Stellar.'
    : online
      ? sales && day.wentOffline
        ? 'The network is back. Let one courier settle for every stall.'
        : 'Cut the network, then buy something.'
      : day.tender === 'card'
        ? card.refused
          ? 'Refused with no network. The chip counts its own taps and cannot count down. Bring the network back.'
          : used >= TAPS
            ? 'The card is empty. Try it once more at any stall.'
            : 'Tap the card at each stall. No stall knows what the others took.'
        : !sales
        ? 'Pick something to buy at any stall.'
        : !day.restored
          ? 'Keep shopping, or cheat: restore this morning’s backup and spend the same money again.'
          : byPhone <= DEPOSIT
            ? 'The phone forgot its payments, but the stalls kept their halves. Spend the money again.'
            : card.refused
              ? 'Bring the network back.'
              : `The stalls handed over ${dollars(byPhone)} of goods against a ${dollars(DEPOSIT)} purse. Cover will pay. Now try to overspend the tap card.`

  return (
    <div className="day">
      <div className="bar">
        <p className="next" aria-live="polite">
          {next}
        </p>
        <button type="button" role="switch" aria-checked={online} className="switch" onClick={flip} disabled={settled}>
          <span className="knob" />
          {online ? 'Network on' : 'Network off'}
        </button>
        {problem && <Problem>{problem}</Problem>}
      </div>

      <div className="floor">
        <div className="payer" ref={phone}>
          <div className="tender" role="group" aria-label="Pay with">
            {(['phone', 'card'] as const).map((t) => (
              <button
                type="button"
                key={t}
                aria-pressed={day.tender === t}
                disabled={!!busy || settled}
                onClick={() => {
                  setAsked(null)
                  setProblem('')
                  update({ tender: t })
                }}
              >
                {t === 'phone' ? 'Pay by phone' : 'Pay by card'}
              </button>
            ))}
          </div>
          {day.tender === 'card' ? (
            <section className="wallet" aria-label="Shopper’s tap card">
              <CardFace taps={TAPS} used={used} />
              <p>
                Up to {dollars(PER_TAP)} a tap. No phone, battery or cover. The chip signs each sale with a count that only goes up, so
                a till can see when the card is spent.
              </p>
              {card.real ? (
                <p className="good">Reading your security key.</p>
              ) : (
                <>
                  <p>
                    This is a practice card. It signs the same bytes as a real one, but the chip is simulated in this page.
                  </p>
                  {'credentials' in navigator && (
                    <button type="button" onClick={useRealKey} disabled={!online || !!busy || settled || used > 0}>
                      {busy === 'enroll' ? 'Touch your key each time it blinks' : 'Use my own security key'}
                    </button>
                  )}
                </>
              )}
            </section>
          ) : (
        <section className="phone" aria-label="Shopper’s phone">
          <p className="purse-name">Purse {day.phone.purse.id}</p>
          <p className="left">{dollars(balance(day.phone))}</p>
          <p className="of">left of {dollars(DEPOSIT)}</p>
          {asked && askedStall ? (
            <div className="ask">
              <p>
                Pay <strong>{askedStall.name}</strong> {dollars(asked.amount)}?
              </p>
              <button type="button" className="main" onClick={confirm} disabled={!!busy}>
                Pay {dollars(asked.amount)}
              </button>
              <button type="button" className="quiet" onClick={() => { setAsked(null); setProblem('') }}>
                Cancel
              </button>
            </div>
          ) : (
            <ul className="halves">
              {day.phone.stalls.map((s) => (
                <li key={s.id}>
                  <span>{s.name}</span>
                  <Stick total={day.phone.totals[s.id] ?? 0n} half="top" />
                </li>
              ))}
            </ul>
          )}
          <button
            type="button"
            className="cheat"
            disabled={!!busy || settled || spent(day.phone) === 0n}
            onClick={() => {
              setAsked(null)
              setProblem('')
              update({ phone: day.morning, restored: true })
            }}
          >
            Cheat: restore this morning’s backup
          </button>
        </section>
          )}
        </div>

        <div className="stalls">
          {day.tills.map((till, i) => {
            const stall = STALLS[i]!
            const note = till.notes[day.phone.purse.id]
            return (
              <section key={till.stall} className={`stall stall-${i}`} aria-label={stall.name}>
                <div className="awning" aria-hidden="true" />
                <h3>{stall.name}</h3>
                <div className="goods">
                  {stall.goods.map(([name, price]) => (
                    <button
                      type="button"
                      key={name}
                      disabled={!!busy || settled || (day.tender === 'card' && price > PER_TAP)}
                      onClick={() => {
                        setProblem('')
                        if (day.tender === 'card') return charge(i, price)
                        setAsked({ stall: till.stall, amount: price })
                        // On a small screen the phone sits above the stalls.
                        phone.current?.scrollIntoView({ block: 'nearest' })
                      }}
                    >
                      <span>{name}</span>
                      {dollars(price)}
                    </button>
                  ))}
                </div>
                <Stick total={takings(till)} half="bottom" />
                <p className="owed">
                  {day.paid ? (
                    <>
                      <strong>{dollars(day.paid.stalls[i]!)}</strong> paid of {dollars(takings(till))} owed
                    </>
                  ) : (
                    <>
                      <strong>{dollars(takings(till))}</strong> owed
                    </>
                  )}
                </p>
                {note && !settled && (
                  <details>
                    <summary>Signed payment</summary>
                    <Qr code={{ kind: 'notes', notes: [note] }} label={`Signed payment to ${stall.name}`} />
                  </details>
                )}
              </section>
            )
          })}
        </div>
      </div>

      <div className="close">
        {day.paid ? (
          <>
            <p className="verdict">
              {day.paid.claimed > 0n && (day.paid.covered > 0n
                ? `The purse held ${dollars(DEPOSIT)} and spent ${dollars(day.paid.claimed)}. The market’s cover paid the other ${dollars(day.paid.covered)}, so no stall lost anything. The overspend is on record against purse ${day.phone.purse.id}.`
                : `The phone’s payments came from its purse. ${dollars(DEPOSIT - day.paid.claimed)} stays in it.`)}
              {day.paid.cardSpent > 0n && ` The card spent ${dollars(day.paid.cardSpent)}, all of it from its own deposit.`}
            </p>
            <p>
              {day.txs.settle && <TxLink hash={day.txs.settle}>See the phone payments settle</TxLink>}{' '}
              {day.txs.settleTaps && <TxLink hash={day.txs.settleTaps}>See the card payments settle</TxLink>}{' '}
              <a href={`#/market/${day.market}`}>Open this market’s books</a>
            </p>
            <button
              type="button"
              className="main"
              onClick={() => {
                setNetwork(true)
                setDay(null)
              }}
            >
              Start a new day
            </button>
          </>
        ) : (
          <>
            <button type="button" className="main" onClick={settle} disabled={!online || !count || !!busy}>
              {busy === 'settle' ? 'Settling on Stellar' : 'Settle for every stall'}
            </button>
            <p>
              {online
                ? `${count} signed ${count === 1 ? 'payment' : 'payments'} waiting. One person settles them all.`
                : `Requests tried while off: ${requestsWhileOff()}. You can also use airplane mode and reload the page.`}
            </p>
          </>
        )}
      </div>
    </div>
  )
}
