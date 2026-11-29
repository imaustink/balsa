import { diffLines, diffStats } from '../lib/diff'

export function Diff({ before, after, path }: { before: string; after: string; path?: string }) {
  const d = diffLines(before, after)
  const s = diffStats(d)
  return (
    <div className="diff">
      {path && (
        <div className="diff-head">
          <span className="mono">{path}</span>
          <span><b className="add">+{s.add}</b> <b className="del">−{s.del}</b></span>
        </div>
      )}
      <pre>
        {d.map((l, i) => (
          <div key={i} className={`dl dl-${l.op === '+' ? 'add' : l.op === '-' ? 'del' : 'eq'}`}>
            <span className="ln">{l.a ?? ''}</span>
            <span className="ln">{l.b ?? ''}</span>
            <span className="op">{l.op}</span>
            <span className="tx">{l.text || ' '}</span>
          </div>
        ))}
        {d.length === 0 && <div className="dl dl-eq"><span className="tx dim">(empty)</span></div>}
      </pre>
    </div>
  )
}

/** YAML with light syntax colouring. */
export function YamlView({ text }: { text: string }) {
  return (
    <pre className="yaml">
      {text.split('\n').map((line, i) => <div key={i}><span className="ln">{i + 1}</span>{colour(line)}</div>)}
    </pre>
  )
}

function colour(line: string) {
  const c = line.indexOf('#')
  if (/^\s*#/.test(line)) return <span className="y-com">{line}</span>
  const m = /^(\s*-?\s*)([\w.\-/]+)(:)(\s*)(.*)$/.exec(c > 0 && !/["']/.test(line.slice(0, c)) ? line.slice(0, c) : line)
  const tail = c > 0 && !/["']/.test(line.slice(0, c)) ? <span className="y-com">{line.slice(c)}</span> : null
  if (!m) return <>{val(line)}{tail}</>
  return <>{m[1]}<span className="y-key">{m[2]}</span>{m[3]}{m[4]}{val(m[5])}{tail}</>
}

function val(v: string) {
  if (!v) return null
  if (/^(true|false|null)$/.test(v.trim())) return <span className="y-bool">{v}</span>
  if (/^-?\d+(\.\d+)?$/.test(v.trim())) return <span className="y-num">{v}</span>
  if (/^["'].*["']$/.test(v.trim())) return <span className="y-str">{v}</span>
  return <span className="y-val">{v}</span>
}
