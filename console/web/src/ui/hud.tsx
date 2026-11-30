import type { ReactNode } from 'react'
import type { Sample } from '../lib/api'
import { healthColor, type Health } from '../lib/model'

export function Panel({ title, right, children, className = '', tone }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string; tone?: 'bad' | 'holo' }) {
  return (
    <section className={`panel ${tone ? 'tone-' + tone : ''} ${className}`}>
      <i className="corner tl" /><i className="corner tr" /><i className="corner bl" /><i className="corner br" />
      {title && <header className="panel-head"><span>{title}</span>{right}</header>}
      {children}
    </section>
  )
}

/** value null: unknown (no metrics-server); the dial stays empty. */
export function Gauge({ value, label, sub, size = 92 }: { value: number | null; label: string; sub?: string; size?: number }) {
  const r = size / 2 - 8
  const c = 2 * Math.PI * r
  const arc = 0.75 // a 270° dial
  const v = Math.max(0, Math.min(1, value ?? 0))
  const hue = v > 0.85 ? 352 : v > 0.65 ? 40 : 182
  return (
    <div className="gauge" style={{ width: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <g transform={`rotate(135 ${size / 2} ${size / 2})`}>
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="hsl(200 50% 30% / .35)" strokeWidth={5}
            strokeDasharray={`${c * arc} ${c}`} strokeLinecap="round" />
          {Array.from({ length: 28 }).map((_, i) => {
            const a = (i / 27) * arc * 2 * Math.PI
            const x1 = size / 2 + Math.cos(a) * (r + 6), y1 = size / 2 + Math.sin(a) * (r + 6)
            const x2 = size / 2 + Math.cos(a) * (r + 3), y2 = size / 2 + Math.sin(a) * (r + 3)
            return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} stroke="hsl(190 80% 60% / .25)" strokeWidth={1} />
          })}
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={`hsl(${hue} 100% 60%)`} strokeWidth={5}
            strokeDasharray={`${c * arc * v} ${c}`} strokeLinecap="round" className="gauge-arc"
            style={{ filter: `drop-shadow(0 0 6px hsl(${hue} 100% 55% / .8))` }} />
        </g>
        <text x="50%" y="50%" dy={2} textAnchor="middle" className="gauge-val">{value == null ? '—' : <>{Math.round(v * 100)}<tspan className="gauge-pct">%</tspan></>}</text>
        <text x="50%" y="50%" dy={18} textAnchor="middle" className="gauge-label">{label}</text>
      </svg>
      {sub && <div className="gauge-sub">{sub}</div>}
    </div>
  )
}

export function Sparkline({ data, k, w = 220, h = 44, hue = 182 }: { data: Sample[]; k: 'cpu' | 'mem'; w?: number; h?: number; hue?: number }) {
  if (data.length < 2) return <svg width={w} height={h} className="spark"><line x1={0} x2={w} y1={h - 2} y2={h - 2} stroke={`hsl(${hue} 100% 60% / .3)`} strokeDasharray="2 4" /></svg>
  const vals = data.map(d => d[k])
  const max = Math.max(0.2, ...vals) * 1.15
  const step = w / (90 - 1)
  const off = w - (vals.length - 1) * step
  const pts = vals.map((v, i) => [off + i * step, h - (v / max) * (h - 4) - 2])
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')
  const area = `${line} L${w},${h} L${off},${h} Z`
  return (
    <svg width={w} height={h} className="spark">
      <defs>
        <linearGradient id={`sg-${k}`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor={`hsl(${hue} 100% 60%)`} stopOpacity=".35" />
          <stop offset="1" stopColor={`hsl(${hue} 100% 60%)`} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#sg-${k})`} />
      <path d={line} fill="none" stroke={`hsl(${hue} 100% 65%)`} strokeWidth={1.5} />
      <circle cx={pts[pts.length - 1][0]} cy={pts[pts.length - 1][1]} r={2.5} fill={`hsl(${hue} 100% 80%)`} className="spark-dot" />
    </svg>
  )
}

export function Dot({ health, pulse }: { health: Health | string; pulse?: boolean }) {
  return <i className={`dot ${pulse || health === 'degraded' || health === 'progressing' ? 'pulse' : ''}`} style={{ '--c': healthColor(health) } as React.CSSProperties} />
}

export function Pill({ children, tone = 'dim', title }: { children: ReactNode; tone?: 'ok' | 'warn' | 'bad' | 'dim' | 'holo' | 'accent'; title?: string }) {
  return <span className={`pill pill-${tone}`} title={title}>{children}</span>
}

export function PodBar({ statuses }: { statuses: string[] }) {
  return (
    <span className="podbar">
      {statuses.slice(0, 24).map((s, i) => <i key={i} className={`seg st-bg-${s}`} />)}
      {statuses.length > 24 && <em>+{statuses.length - 24}</em>}
    </span>
  )
}

export function Copy({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <button className="copy" title="Copy" onClick={e => {
      e.stopPropagation()
      navigator.clipboard?.writeText(text)
      const el = e.currentTarget
      el.classList.add('copied')
      setTimeout(() => el.classList.remove('copied'), 900)
    }}>{children ?? '⧉'}</button>
  )
}
