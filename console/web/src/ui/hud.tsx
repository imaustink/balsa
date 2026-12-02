import type { ReactNode } from 'react'
import type { Sample, SiteCheck } from '../lib/api'
import { siteLine, siteTone } from '../lib/network'
import { healthColor, type Health } from '../lib/model'

export function Panel({ title, right, children, className = '', tone }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string; tone?: 'bad' | 'holo' }) {
  return (
    <section className={`panel ${tone ? 'tone-' + tone : ''} ${className}`}>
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
  const color = v > 0.85 ? 'var(--bad)' : v > 0.65 ? 'var(--warn)' : 'var(--accent)'
  return (
    <div className="gauge" style={{ width: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <g transform={`rotate(135 ${size / 2} ${size / 2})`}>
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(236, 238, 242, .08)" strokeWidth={4}
            strokeDasharray={`${c * arc} ${c}`} strokeLinecap="round" />
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={4}
            strokeDasharray={`${c * arc * v} ${c}`} strokeLinecap="round" className="gauge-arc" />
        </g>
        <text x="50%" y="50%" dy={2} textAnchor="middle" className="gauge-val">{value == null ? '—' : <>{Math.round(v * 100)}<tspan className="gauge-pct">%</tspan></>}</text>
        <text x="50%" y="50%" dy={18} textAnchor="middle" className="gauge-label">{label}</text>
      </svg>
      {sub && <div className="gauge-sub">{sub}</div>}
    </div>
  )
}

export function Sparkline({ data, k, w = 220, h = 44, hue = 187 }: { data: Sample[]; k: 'cpu' | 'mem'; w?: number; h?: number; hue?: number }) {
  if (data.length < 2) return <svg width={w} height={h} className="spark"><line x1={0} x2={w} y1={h - 2} y2={h - 2} stroke="rgba(236, 238, 242, .14)" strokeDasharray="2 4" /></svg>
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
          <stop offset="0" stopColor={`hsl(${hue} 70% 58%)`} stopOpacity=".2" />
          <stop offset="1" stopColor={`hsl(${hue} 70% 58%)`} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#sg-${k})`} />
      <path d={line} fill="none" stroke={`hsl(${hue} 70% 62%)`} strokeWidth={1.5} />
      <circle cx={pts[pts.length - 1][0]} cy={pts[pts.length - 1][1]} r={2.5} fill={`hsl(${hue} 70% 72%)`} className="spark-dot" />
    </svg>
  )
}

export function Dot({ health, pulse }: { health: Health | string; pulse?: boolean }) {
  return <i className={`dot ${pulse || health === 'degraded' || health === 'progressing' ? 'pulse' : ''}`} style={{ '--c': healthColor(health) } as React.CSSProperties} />
}

/** A site's last check, as a small light: up, slow, down. Nothing when
 *  the site isn't checked. */
export function SiteLight({ check }: { check?: SiteCheck }) {
  const tone = siteTone(check)
  if (!check || !tone) return null
  return <i className={`site-check t-${tone}`} title={`${check.url}: ${siteLine(check)}`} aria-label={siteLine(check)} />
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
