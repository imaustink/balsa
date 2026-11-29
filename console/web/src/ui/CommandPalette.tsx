import { useEffect, useMemo, useRef, useState } from 'react'
import { IconSearch } from './icons'

export interface Command { id: string; label: string; hint?: string; group: string; run: () => void }

export function CommandPalette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const [q, setQ] = useState('')
  const [i, setI] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { input.current?.focus() }, [])
  const shown = useMemo(() => {
    const t = q.toLowerCase().trim()
    if (!t) return commands.slice(0, 40)
    return commands
      .map(c => ({ c, s: score(c.label.toLowerCase() + ' ' + (c.hint ?? '').toLowerCase(), t) }))
      .filter(x => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 40).map(x => x.c)
  }, [q, commands])
  useEffect(() => setI(0), [q])
  const run = (c?: Command) => { if (c) { onClose(); c.run() } }
  let lastGroup = ''
  return (
    <div className="modal-back palette-back" onClick={onClose}>
      <div className="palette" onClick={e => e.stopPropagation()}>
        <div className="palette-input">
          <IconSearch width={18} />
          <input ref={input} value={q} placeholder="Jump to an app, a view, or an action…" onChange={e => setQ(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setI(x => Math.min(shown.length - 1, x + 1)) }
              if (e.key === 'ArrowUp') { e.preventDefault(); setI(x => Math.max(0, x - 1)) }
              if (e.key === 'Enter') run(shown[i])
              if (e.key === 'Escape') onClose()
            }} />
          <kbd>esc</kbd>
        </div>
        <div className="palette-list">
          {shown.map((c, k) => {
            const head = c.group !== lastGroup ? (lastGroup = c.group) : null
            return (
              <div key={c.id}>
                {head && <div className="palette-group">{head}</div>}
                <button className={`palette-item ${k === i ? 'on' : ''}`} onMouseEnter={() => setI(k)} onClick={() => run(c)}>
                  <span>{c.label}</span>{c.hint && <em>{c.hint}</em>}
                </button>
              </div>
            )
          })}
          {shown.length === 0 && <div className="palette-empty">No match.</div>}
        </div>
      </div>
    </div>
  )
}

function score(hay: string, needle: string) {
  if (hay.includes(needle)) return 100 - hay.indexOf(needle)
  let j = 0
  for (const ch of hay) if (ch === needle[j]) j++
  return j === needle.length ? 10 : 0
}
