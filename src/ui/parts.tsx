import jsQR from 'jsqr'
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { encode as qrMatrix } from 'uqr'
import { type Code, decode, encode } from '../core/code.ts'
import { explorer } from '../core/chain.ts'
import { dollars, UNIT } from '../core/money.ts'
import { PhoneRefused } from '../core/phone.ts'
import { TillRefused } from '../core/till.ts'
import { explain } from './words.ts'

// ------------------------------------------------------------------- stick

const CUTS = [
  { worth: 100n * UNIT, width: 30, depth: 13 },
  { worth: 10n * UNIT, width: 19, depth: 11 },
  { worth: UNIT, width: 8, depth: 8 },
]
const GAP = 3

/** Bigger cuts for bigger money, the way English tally sticks were cut. */
function cuts(total: bigint) {
  const out: { width: number; depth: number }[] = []
  let left = total
  for (const { worth, width, depth } of CUTS) {
    for (; left >= worth; left -= worth) out.push({ width, depth })
  }
  if (left > 0n) out.push({ width: 2.5, depth: 6 })
  return out
}

/**
 * One half of a split tally stick. The phone keeps the top half and the till
 * keeps the bottom. Same total, same cuts.
 */
export function Stick({ total, half }: { total: bigint; half: 'top' | 'bottom' }) {
  const marks = cuts(total)
  const used = marks.reduce((n, m) => n + m.width + GAP, 28)
  const width = Math.max(190, used)
  const edge = half === 'top' ? 24 : 2
  const into = half === 'top' ? -1 : 1
  let x = 14
  let path = `M0 ${edge}`
  for (const { width: w, depth } of marks) {
    path += `H${x}L${x + w / 2} ${edge + depth * into}L${x + w} ${edge}`
    x += w + GAP
  }
  path += half === 'top' ? `H${width}V9Q${width} 2 ${width - 8} 2H6Q0 2 0 9Z` : `H${width}V17Q${width} 24 ${width - 8} 24H6Q0 24 0 17Z`
  return (
    <svg className={`stick stick-${half}`} viewBox={`0 0 ${width} 26`} role="img" aria-label={`Tally of ${dollars(total)}`}>
      <path d={path} />
    </svg>
  )
}

/** A tap card. Each tap cuts a notch out of its edge, and a cut cannot be undone. */
export function CardFace({ taps, used }: { taps: number; used: number }) {
  const W = 240
  const step = (W - 40) / taps
  const cut = Math.min(26, step * 0.55)
  let path = 'M14 0'
  for (let i = 0; i < Math.min(used, taps); i++) {
    const x = 20 + step * i + (step - cut) / 2
    path += `H${x}L${x + cut / 2} 24L${x + cut} 0`
  }
  path += `H${W - 14}Q${W} 0 ${W} 14V136Q${W} 150 ${W - 14} 150H14Q0 150 0 136V14Q0 0 14 0Z`
  return (
    <svg className="card-face" viewBox={`0 0 ${W} 150`} role="img" aria-label={`Card with ${Math.max(0, taps - used)} of ${taps} taps left`}>
      <path d={path} />
      {Array.from({ length: taps }, (_, i) => i >= used && <circle key={i} cx={20 + step * (i + 0.5)} cy="13" r="3" />)}
      <rect x="22" y="60" width="38" height="29" rx="5" />
      <text x="22" y="128">
        {Math.max(0, taps - used)} of {taps} taps left
      </text>
    </svg>
  )
}

// ---------------------------------------------------------------------- QR

export function Qr({ code, label }: { code: Code; label: string }) {
  const text = encode(code)
  const { d, size } = useMemo(() => {
    const { data, size } = qrMatrix(text, { ecc: 'M', border: 2 })
    let d = ''
    data.forEach((row, y) => row.forEach((on, x) => on && (d += `M${x} ${y}h1v1h-1z`)))
    return { d, size }
  }, [text])
  return (
    <svg className="qr" viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" role="img" aria-label={label}>
      <rect width={size} height={size} fill="#fff" />
      <path d={d} fill="#101828" />
    </svg>
  )
}

/** Draw a code and read it back from the pixels, as a second phone's camera would. */
export function throughTheCamera(code: Code): Code {
  const { data, size } = qrMatrix(encode(code), { ecc: 'M', border: 4 })
  const scale = 4
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size * scale
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = '#000'
  data.forEach((row, y) => row.forEach((on, x) => on && ctx.fillRect(x * scale, y * scale, scale, scale)))
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height)
  const seen = jsQR(pixels.data, pixels.width, pixels.height)
  const read = seen && decode(seen.data)
  if (!read) throw new Error('The code could not be read. Try again.')
  return read
}

/** Camera with a paste box for devices that have none. */
export function Scan<K extends Code['kind']>(props: { kind: K | readonly K[]; label: string; onCode: (code: Extract<Code, { kind: K }>) => void }) {
  const [live, setLive] = useState(false)
  const [text, setText] = useState('')
  const [problem, setProblem] = useState('')
  const video = useRef<HTMLVideoElement>(null)
  const latest = useRef(props)
  latest.current = props

  const take = (raw: string): boolean => {
    const code = decode(raw)
    if (!code || !([latest.current.kind].flat() as Code['kind'][]).includes(code.kind)) {
      setProblem('That is not the code this screen needs.')
      return false
    }
    setProblem('')
    setText('')
    setLive(false)
    latest.current.onCode(code as Extract<Code, { kind: K }>)
    return true
  }

  useEffect(() => {
    if (!live) return
    let stream: MediaStream | undefined
    let timer = 0
    let stopped = false
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    const look = () => {
      const v = video.current
      if (v?.videoWidth) {
        const scale = Math.min(1, 640 / v.videoWidth)
        canvas.width = v.videoWidth * scale
        canvas.height = v.videoHeight * scale
        ctx.drawImage(v, 0, 0, canvas.width, canvas.height)
        const seen = jsQR(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)
        if (seen?.data && take(seen.data)) return
      }
      timer = window.setTimeout(look, 150)
    }
    navigator.mediaDevices
      ?.getUserMedia({ video: { facingMode: 'environment' } })
      .then((s) => {
        if (stopped) return s.getTracks().forEach((t) => t.stop())
        stream = s
        if (video.current) video.current.srcObject = s
        look()
      })
      .catch(() => {
        setLive(false)
        setProblem('The camera is not available. Paste the code instead.')
      })
    return () => {
      stopped = true
      clearTimeout(timer)
      stream?.getTracks().forEach((t) => t.stop())
    }
  }, [live])

  return (
    <div className="scan">
      {live ? (
        <>
          <video ref={video} autoPlay playsInline muted />
          <button type="button" className="quiet" onClick={() => setLive(false)}>
            Stop camera
          </button>
        </>
      ) : (
        <button type="button" className="main" onClick={() => setLive(true)}>
          {props.label}
        </button>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          take(text)
        }}
      >
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="or paste a code" aria-label="Paste a code" />
        <button type="submit" disabled={!text}>
          Use code
        </button>
      </form>
      {problem && <Problem>{problem}</Problem>}
    </div>
  )
}

/** Several codes, one at a time, for more than one code can hold. */
export function ShowAll({ codes, label }: { codes: Code[]; label: string }) {
  const [at, setAt] = useState(0)
  const i = at % codes.length
  return (
    <>
      <Show key={i} code={codes[i]!} label={codes.length > 1 ? `Code ${i + 1} of ${codes.length}. ${label}` : label} />
      {codes.length > 1 && (
        <button type="button" onClick={() => setAt(i + 1)}>
          Next code
        </button>
      )}
    </>
  )
}

export function Show({ code, label }: { code: Code; label: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <figure className="show">
      <Qr code={code} label={label} />
      <figcaption>
        {label}
        <button
          type="button"
          className="quiet"
          onClick={() => navigator.clipboard.writeText(encode(code)).then(() => setCopied(true))}
        >
          {copied ? 'Copied' : 'Copy code'}
        </button>
      </figcaption>
    </figure>
  )
}

// ------------------------------------------------------------------- small

export const Problem = ({ children }: { children: ReactNode }) => (
  <p className="problem" role="alert">
    {children}
  </p>
)

export const TxLink = ({ hash, children }: { hash: string; children: ReactNode }) => (
  <a href={explorer('tx', hash)} target="_blank" rel="noreferrer">
    {children}
  </a>
)

/** Run async work with one busy flag and one readable error. */
export function useWork() {
  const [busy, setBusy] = useState('')
  const [problem, setProblem] = useState('')
  const run = async (label: string, work: () => Promise<void>) => {
    setBusy(label)
    setProblem('')
    try {
      await work()
    } catch (e) {
      // A refusal is the app working. Anything else is worth a trace.
      if (!(e instanceof PhoneRefused || e instanceof TillRefused)) console.error(e)
      setProblem(explain(e))
    } finally {
      setBusy('')
    }
  }
  return { busy, problem, setProblem, run }
}

export const now = () => Math.floor(Date.now() / 1000)
