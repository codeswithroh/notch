import { Stick } from '../ui/parts.tsx'
import { UNIT } from '../core/money.ts'
import { Top } from '../ui/top.tsx'
import { Day } from './Day.tsx'

export function Demo() {
  return (
    <main className="wide demo">
      <Top />
      <header className="demo-head">
        <div>
          <h1>Run a market day</h1>
          <p>One page plays every part. The keys, codes, signatures and Stellar payments are real. The money is not.</p>
        </div>
        <figure className="tally">
          <Stick total={23n * UNIT} half="top" />
          <Stick total={23n * UNIT} half="bottom" />
          <figcaption>Each payment cuts the same notches into both halves, the shopper’s and the stall’s.</figcaption>
        </figure>
      </header>
      <Day />
    </main>
  )
}
