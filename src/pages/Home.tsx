import { type ReactNode, useState } from 'react'
import demo from '../../deployments/demo.json'
import { deployment, explorer } from '../core/chain.ts'
import { dollars, UNIT } from '../core/money.ts'
import { TxLink } from '../ui/parts.tsx'
import { Top } from '../ui/top.tsx'
import { TryCard } from './TryCard.tsx'

export function Home() {
  return (
    <main className="wide home">
      <Top />
      <header className="hero">
        <div>
          <h1>When the network goes down, the market stays open</h1>
          <p>
            Notch lets people pay with no internet, by phone or with a tap card that cannot be spent twice. Every stall is paid on
            Stellar later, in full.
          </p>
          <div className="row">
            <a className="button main" href="#/demo">
              Run a market on testnet
            </a>
            <a className="button" href={`#/market/${demo.market}`}>
              See a finished market
            </a>
          </div>
        </div>
        <TryCard />
      </header>

      <section>
        <h2>Two ways to pay, and what stops a cheat</h2>
        <div className="versus">
          <div>
            <h3>The card stops it</h3>
            <p>
              It is an ordinary FIDO2 security key, the kind people use to log in. The chip signs each sale together with a counter
              that only goes up. Nobody can wind it back, not even the person holding the card.
            </p>
            <p>
              A card with ten taps is good for the next ten counts, and all ten are paid for when the desk issues it. Any stall can
              read the count and know whether it will be paid.
            </p>
          </div>
          <div>
            <h3>The phone’s cheat is already paid for</h3>
            <p>
              A phone can be copied, and with no network nobody can see that its money was spent somewhere else. So the desk locks
              cover on Stellar before the first sale, enough for the worst cheat that phone could manage.
            </p>
            <p>If it happens, the stall is still paid in full, and the overspend is on record against that purse.</p>
          </div>
        </div>
      </section>

      <section>
        <h2>One market day</h2>
        <ol className="daytime">
          <li className="morning">
            <h3>Morning, with signal</h3>
            <p>The desk opens the market, admits stalls and hands out purses and cards. Each till saves the list.</p>
          </li>
          <li className="midday">
            <h3>Midday, no signal</h3>
            <p>Shoppers show a code or tap a card. The till checks the signature and the limit by itself.</p>
          </li>
          <li className="night">
            <h3>Evening, one phone finds signal</h3>
            <p>Anyone carries the signed payments to a connection and settles for every stall. They cannot redirect a cent.</p>
          </li>
        </ol>
      </section>

      <section>
        <h2>The desk knows the cost before it opens</h2>
        <p>Cards need no cover. For phones, move the sliders to see what the desk has to lock.</p>
        <Cover />
      </section>

      <section className="show-books">
        <div>
          <h2>Books that anyone can check</h2>
          <p>
            The dashboard shows where every dollar is: paid, unspent or locked. Organisers run the market from it, and share a public
            link so a donor or a stall can read the same figures from Stellar.
          </p>
          <div className="row">
            <a className="button main" href="#/desk">
              Open the dashboard
            </a>
          </div>
        </div>
        <a href={`#/market/${demo.market}`} aria-label="Open a finished market’s books">
          <img src="/books.png" width="1200" height="820" loading="lazy" alt="The dashboard of a finished market, with money paid to five stalls" />
        </a>
      </section>

      <section>
        <h2>Made for the people running the market</h2>
        <div className="prose">
          <p>
            An aid agency, a festival or a co-op already chooses its stalls and hands out vouchers. With Notch the desk funds purses
            and cards in digital dollars, and shoppers only need one or the other. They never create a Stellar account, buy crypto or
            write down a seed phrase.
          </p>
          <p>
            In a survey of 25 central banks published in December 2026, 92% said offline payments are unavailable in their country or
            exist only in limited or proprietary form.{' '}
            <a
              href="https://www.gi-de.com/en/about-us/press/press-releases/new-omfif-g-d-report-why-digital-payments-need-a-strong-public-foundation"
              target="_blank"
              rel="noreferrer"
            >
              Read the OMFIF and G+D findings
            </a>
          </p>
        </div>
      </section>

      <section className="devices">
        <h2>Run it on separate phones</h2>
        <p>Open each page on its own device. After the morning, they talk only through codes on the screen and taps.</p>
        <nav aria-label="Pages for each device">
          <a href="#/desk">
            <strong>Desk</strong> Open a market, admit stalls, fund purses and cards
          </a>
          <a href="#/purse">
            <strong>Purse</strong> Pay with no network
          </a>
          <a href="#/till">
            <strong>Till</strong> Take payments with no network
          </a>
          <a href="#/courier">
            <strong>Courier</strong> Carry payments to signal and settle them
          </a>
        </nav>
      </section>

      <section>
        <h2>Fair questions</h2>
        <div className="questions">
          <Question ask="What if someone loses a card?">
            Whoever finds it can spend what is left, like cash. There is no PIN yet. The desk decides how much goes on each card.
          </Question>
          <Question ask="Can a till charge too much?">
            A card has no screen, so the shopper trusts the till for the amount. The limit per tap caps the damage. A phone shows the
            amount before it signs.
          </Question>
          <Question ask="Can a shopper and a stall cheat together?">
            With a phone, yes. They can take at most the cover locked for that purse, which the desk sees before opening it. With a
            card they can only take what is on it.
          </Question>
          <Question ask="Which keys work as cards?">
            FIDO2 keys that count each signature by one and do not sync between devices. The desk tests a key before issuing it. So far
            this is tested with a virtual key in Chromium, not a physical one.
          </Question>
          <Question ask="Is this real money?">
            Not yet. It runs on Stellar testnet with play dollars, and nobody has audited the contract.
          </Question>
        </div>
      </section>

      <section className="record">
        <h2>Check our claims</h2>
        <p>
          On market {demo.market}, one purse of $20 was spent at five stalls for $100. All five were paid in{' '}
          <TxLink hash={demo.transactions.settle}>one transaction</TxLink>. A tap card paid four stalls{' '}
          <TxLink hash={demo.transactions.settleTaps}>from its own deposit</TxLink>. Read the{' '}
          <a href={explorer('contract', deployment.notch)} target="_blank" rel="noreferrer">
            contract on Stellar testnet
          </a>
          , or run <code>npm run verify</code> to check every figure yourself.
        </p>
      </section>
      <footer>
        Testnet only, with play money. England kept accounts on split, notched sticks for about 700 years, which is where the name
        comes from.
      </footer>
    </main>
  )
}

const Question = ({ ask, children }: { ask: string; children: ReactNode }) => (
  <details>
    <summary>{ask}</summary>
    <p>{children}</p>
  </details>
)

function Cover() {
  const [stalls, setStalls] = useState(10)
  const [deposit, setDeposit] = useState(50)
  const [cap, setCap] = useState(10)
  const limit = Math.min(cap, deposit)
  const worst = limit * stalls
  const cover = Math.max(0, worst - deposit)
  const money = (n: number) => dollars(BigInt(n) * UNIT).replace('.00', '')
  return (
    <div className="cover">
      <div className="dials">
        <Dial label="Stalls in the market" value={stalls} set={setStalls} min={1} max={40} show={String(stalls)} />
        <Dial label="Money in a purse" value={deposit} set={setDeposit} min={5} max={200} step={5} show={money(deposit)} />
        <Dial label="Most it can spend at one stall" value={cap} set={setCap} min={1} max={100} show={money(cap)} />
      </div>
      <p className="answer" aria-live="polite">
        {cover === 0 ? (
          <>
            The worst cheat is {money(worst)}, and the purse already holds {money(deposit)}. <strong>No cover needed.</strong>
          </>
        ) : (
          <>
            The worst cheat spends {money(limit)} at all {stalls} stalls, {money(worst)} in total. The purse holds{' '}
            {money(deposit)}, so the desk locks <strong>{money(cover)} of cover.</strong> It comes back if nobody cheats.
          </>
        )}
      </p>
    </div>
  )
}

function Dial(p: { label: string; value: number; set: (n: number) => void; min: number; max: number; step?: number; show: string }) {
  return (
    <label className="dial">
      <span>{p.label}</span>
      <output>{p.show}</output>
      <input type="range" min={p.min} max={p.max} step={p.step ?? 1} value={p.value} onChange={(e) => p.set(Number(e.target.value))} />
    </label>
  )
}
