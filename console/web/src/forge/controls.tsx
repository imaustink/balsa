import type { ReactNode } from 'react'
import type { Issue } from './spec'

export function Field({ label, hint, issues = [], children }: { label: string; hint?: string; issues?: Issue[]; children: ReactNode }) {
  const bad = issues.some(i => i.level === 'error')
  return (
    <div className={`field ${bad ? 'bad' : ''}`}>
      <span className="f-label">{label}{hint && <i>{hint}</i>}</span>
      {children}
      {issues.map((x, i) => <IssueLine key={i} i={x} />)}
    </div>
  )
}

export function IssueLine({ i }: { i: Issue }) {
  return <div className={`issue ${i.level}`}>{i.level === 'error' ? '✕' : '!'} {i.msg}</div>
}

export function Seg<T extends string>({ value, options, onChange, small }: { value: T; options: [T, string][]; onChange: (v: T) => void; small?: boolean }) {
  return (
    <div className={`seg ${small ? 'small' : ''}`}>
      {options.map(([v, l]) => <button key={v} type="button" className={v === value ? 'on' : ''} onClick={() => onChange(v)}>{l}</button>)}
    </div>
  )
}

export function Toggle({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className={`toggle ${on ? 'on' : ''}`} onClick={e => { e.preventDefault(); onChange(!on) }}><i /></button>
}

export function Stepper({ value, min, max, onChange }: { value: number; min: number; max: number; onChange: (v: number) => void }) {
  return (
    <div className="stepper">
      <button type="button" onClick={() => onChange(Math.max(min, value - 1))}>−</button>
      <span>{value}</span>
      <button type="button" onClick={() => onChange(Math.min(max, value + 1))}>+</button>
    </div>
  )
}
