import { Fragment, useMemo, useState } from 'react'
import { useDNS, type Answer, type RepoState, type Snapshot } from '../lib/api'
import {
  applyDNSEdits, blockyAddress, byName, clusterHosts, coveringRecord, diffRecords, fmtLookup, ingressAddress, isPrivate,
  nameIssues, readBlocky, recordIssues, recordState, serverIssues, stagedDNS, type DNSEdit, type DNSRecord,
} from '../lib/dns'
import { StageModal } from '../ui/StageModal'
import { Panel, Pill } from '../ui/hud'
import { IconClose, IconDNS, IconEdit, IconPlus, IconTrash } from '../ui/icons'

const editKey = (e: DNSEdit) => e.kind === 'record' ? `r:${e.name}` : `f:${e.domain}`

/** The LAN's DNS (Blocky): its local records, split horizon for the
 *  cluster's hostnames, and conditional forwarding. Edits collect into one
 *  pull request against Blocky's values file. */
export function DNS({ snap, repo, onStaged }: { snap: Snapshot; repo: RepoState | null; onStaged: () => void }) {
  const file = repo?.dns
  const dnsFile = snap.cluster.repo.dnsFile
  const writable = !!(snap.cluster.repo.writable && dnsFile && file)
  const [edits, setEdits] = useState<Map<string, DNSEdit>>(new Map())
  const [staging, setStaging] = useState(false)
  const [adding, setAdding] = useState<null | { name: string; value: string; editing?: boolean }>(null)
  const [addingFwd, setAddingFwd] = useState<null | { domain: string; servers: string; editing?: boolean }>(null)

  const current = useMemo(() => readBlocky(file?.content), [file?.content])
  const next = useMemo(() => (edits.size ? applyDNSEdits(file?.content, [...edits.values()]) : file?.content ?? ''), [file?.content, edits])
  const draft = useMemo(() => (edits.size ? readBlocky(next) : current), [next, current, edits.size])
  const changed = useMemo(() => diffRecords(current, draft), [current, draft])
  const fwdChanged = useMemo(() => {
    const b = new Map(current.conditional.map(f => [f.domain, f.servers])), a = new Map(draft.conditional.map(f => [f.domain, f.servers]))
    return new Set([...a.keys(), ...b.keys()].filter(k => a.get(k) !== b.get(k)))
  }, [current, draft])
  const staged = stagedDNS(repo?.proposals ?? [], snap.cluster.repo)

  const hosts = useMemo(() => clusterHosts(snap), [snap])
  const names = useMemo(() => [...draft.records.map(r => r.name), ...current.records.map(r => r.name), ...hosts.map(h => h.host)], [draft, current, hosts])
  const dns = useDNS(names)
  const ingress = ingressAddress(snap)
  const blocky = blockyAddress(snap)

  const edit = (e: DNSEdit) => setEdits(m => {
    const n = new Map(m)
    // Back to what the file says: no edit.
    const was = e.kind === 'record' ? current.records.find(r => r.name === e.name)?.value ?? null : current.conditional.find(f => f.domain === e.domain)?.servers ?? null
    const now = e.kind === 'record' ? e.value : e.servers
    if (was === now) n.delete(editKey(e))
    else n.set(editKey(e), e)
    return n
  })

  const title = () => {
    const recs = changed.length, fw = fwdChanged.size
    if (recs === 1 && !fw) {
      const c = changed[0]
      return c.now === undefined ? `DNS: remove ${c.name}` : c.was === undefined ? `DNS: ${c.name} → ${c.now}` : `DNS: ${c.name} → ${c.now}`
    }
    return `DNS: ${[recs && `${recs} record${recs > 1 ? 's' : ''}`, fw && `${fw} forwarding rule${fw > 1 ? 's' : ''}`].filter(Boolean).join(', ')}`
  }
  const body = () => [
    'Changes the LAN\'s DNS (Blocky):', '',
    ...changed.map(c => c.now === undefined ? `- remove **${c.name}** (was ${c.was})` : c.was === undefined ? `- add **${c.name}** → ${c.now}` : `- **${c.name}**: ${c.was} → ${c.now}`),
    ...[...fwdChanged].map(d => {
      const now = draft.conditional.find(f => f.domain === d)?.servers
      return now ? `- forward **${d}** to ${now}` : `- stop forwarding **${d}**`
    }),
    '', 'Once merged, Argo CD rolls Blocky (one replica at a time) and the LAN gets the new answers. A record answers for its subdomains too.',
  ].join('\n')

  return (
    <div className="page dns-page">
      <div className="page-head">
        <div>
          <div className="eyebrow">DNS · Blocky{blocky ? ` · ${blocky}:53` : ''}{dnsFile ? ` · ${dnsFile}` : ''}</div>
          <h1>DNS</h1>
          <p className="lede">What the LAN's DNS server answers. Your own names, split horizon for the cluster's sites, and which resolvers answer for local domains. Every change is a pull request against Blocky's config.</p>
        </div>
        <div className="page-tools">
          {edits.size > 0 && <button onClick={() => setEdits(new Map())}>Discard</button>}
          <button className="primary" disabled={!edits.size || !writable} onClick={() => setStaging(true)}>
            Stage {edits.size || ''} change{edits.size === 1 ? '' : 's'}
          </button>
        </div>
      </div>

      {!dnsFile && (
        <Panel className="empty-panel">
          <div className="empty-icon"><IconDNS width={40} /></div>
          <div>
            The console doesn't edit DNS here: it needs Blocky's values file in the config repo (<span className="mono">BALSA_DNS_FILE</span>, set by
            balsa when the blocky component is enabled and the console's repo is the config repo). Live answers below still work if it can reach Blocky.
          </div>
        </Panel>
      )}
      {repo?.error && <div className="err-line">Config repo: {repo.error}</div>}
      {current.error && <div className="err-line">{dnsFile}: {current.error}</div>}
      {dns.error && <div className="err-line">Live answers: {dns.error}</div>}
      {dnsFile && !writable && snap.cluster.repo.readOnly && <div className="dim small">Read-only: {snap.cluster.repo.readOnly}.</div>}

      {staged.length > 0 && (
        <Panel tone="holo" title={<>Waiting to merge</>} className="dns-staged">
          {staged.map(s => {
            const d = diffRecords(current, readBlocky(s.content))
            return (
              <div key={s.proposal.number} className="fw-row staged">
                <div className="grow">
                  <div className="fw-main"><a href={s.proposal.url} target="_blank" rel="noreferrer">#{s.proposal.number}</a> <span>{s.proposal.title}</span></div>
                  <div className="dim small">{d.length ? d.map(c => `${c.name}${c.now ? ` → ${c.now}` : ' removed'}`).join(' · ') : 'other settings'}</div>
                </div>
                <Pill tone="holo">staged</Pill>
              </div>
            )
          })}
        </Panel>
      )}

      <div className="dns-grid">
        <Panel title={<>Local records <em className="count">{draft.records.length}</em></>} className="dns-records"
          right={writable && !adding ? <button className="add-btn" onClick={() => setAdding({ name: '', value: ingress ?? '' })}><IconPlus width={13} /> Record</button> : undefined}>
          <p className="sec-note">Blocky answers these itself (<span className="mono">customDNS</span>). A record covers its subdomains too; a name can hold IPv4 and IPv6 addresses, or <span className="mono">CNAME(name)</span>.</p>
          {adding && (
            <RecordForm init={adding} snap={snap} taken={draft.records.map(r => r.name)} onCancel={() => setAdding(null)}
              onSave={(name, value, was) => {
                if (was && was !== name) edit({ kind: 'record', name: was, value: null })
                edit({ kind: 'record', name, value }); setAdding(null)
              }} />
          )}
          <div className="dns-table">
            <div className="dt-head"><span>Name</span><span>Answer</span><span>LAN now</span><span>Internet</span><span /></div>
            {mergeRows(current.records, draft.records).map(({ r, was, gone }) => {
              const a = dns.answers.get(r.name)
              const st = gone ? 'removing' : was === undefined && !current.records.some(x => x.name === r.name) ? 'new' : was !== undefined ? 'changed' : recordState(r, a)
              return (
                <div key={r.name} className={`dt-row ${gone ? 'gone' : ''} ${st === 'new' || st === 'changed' ? 'edited' : ''}`}>
                  <span className="mono name">{dotBreaks(r.name)}{splitMark(a)}</span>
                  <span className="mono">{was !== undefined && <s className="dim">{was}</s>} {r.value}</span>
                  <span className="mono dim">{fmtLookup(a?.lan)}</span>
                  <span className="mono dim">{fmtLookup(a?.public)}</span>
                  <span className="dt-act">
                    {st === 'live' ? <Pill tone="ok" title="Blocky answers with this">live</Pill>
                      : st === 'pending' ? <Pill tone="warn" title="Blocky answers something else: not merged or not rolled out yet">not live</Pill>
                        : st === 'unknown' ? <Pill tone="dim">?</Pill>
                          : <Pill tone="holo">{st}</Pill>}
                    {writable && !gone && <button className="icon-btn" title="Edit" onClick={() => setAdding({ name: r.name, value: r.value, editing: true })}><IconEdit width={14} /></button>}
                    {writable && (gone
                      ? <button className="icon-btn" title="Keep it" onClick={() => edit({ kind: 'record', name: r.name, value: current.records.find(x => x.name === r.name)!.value })}><IconClose width={14} /></button>
                      : <button className="icon-btn" title="Remove" onClick={() => edit({ kind: 'record', name: r.name, value: null })}><IconTrash width={14} /></button>)}
                  </span>
                </div>
              )
            })}
            {!draft.records.length && !current.records.length && <div className="empty">No local records yet.</div>}
          </div>
        </Panel>

        <Panel title={<>Split horizon <em className="count">{hosts.length}</em></>} className="dns-split">
          <p className="sec-note">
            The cluster's sites, as the LAN and the internet see them. A local record answers the LAN with the ingress's LAN address
            {ingress ? <> (<span className="mono">{ingress}</span>)</> : null}, so traffic stays inside instead of going out to the router and back,
            and LAN-only names needn't be in public DNS at all.
          </p>
          <div className="dns-table split">
            <div className="dt-head"><span>Host</span><span>LAN gets</span><span>Internet gets</span><span /></div>
            {hosts.map(h => {
              const a = dns.answers.get(h.host)
              const rec = coveringRecord(draft.records, h.host)
              const note = splitNote(h, a, ingress, rec)
              return (
                <div key={h.host} className="dt-row">
                  <span className="mono name">{dotBreaks(h.host)}<em>{h.lan ? 'LAN only' : 'public'}{rec ? (rec.name === h.host ? ' · local record' : ` · under ${rec.name}`) : ''}</em></span>
                  <span className="mono">{fmtLookup(a?.lan)}{rec && edits.has(`r:${rec.name}`) && rec.addrs.join() !== (a?.lan.addrs ?? []).join() && <em className="holo-text"> → {rec.value}</em>}</span>
                  <span className={`mono ${a?.public?.addrs?.some(isPrivate) ? 'warn-text' : 'dim'}`}>{fmtLookup(a?.public)}</span>
                  <span className="dt-act">
                    {note && <Pill tone={note.tone} title={note.why}>{note.label}</Pill>}
                    {writable && ingress && !rec && <button className="link" onClick={() => edit({ kind: 'record', name: h.host, value: ingress })}>answer on the LAN</button>}
                  </span>
                </div>
              )
            })}
            {!hosts.length && <div className="empty">The cluster serves no hostnames.</div>}
          </div>
        </Panel>

        <Panel title={<>Conditional forwarding <em className="count">{draft.conditional.length}</em></>} className="dns-cond"
          right={writable && !addingFwd ? <button className="add-btn" onClick={() => setAddingFwd({ domain: '', servers: '' })}><IconPlus width={13} /> Rule</button> : undefined}>
          <p className="sec-note">Names under these domains (and their reverse lookups, <span className="mono">x.168.192.in-addr.arpa</span>) go to the resolver that knows them, usually the router for DHCP hostnames.</p>
          {addingFwd && (
            <ForwardForm init={addingFwd} onCancel={() => setAddingFwd(null)}
              onSave={(domain, servers, was) => {
                if (was && was !== domain) edit({ kind: 'forward', domain: was, servers: null })
                edit({ kind: 'forward', domain, servers }); setAddingFwd(null)
              }} />
          )}
          <div className="dns-table cond">
            {[...new Set([...current.conditional.map(f => f.domain), ...draft.conditional.map(f => f.domain)])].sort(byName).map(d => {
              const now = draft.conditional.find(f => f.domain === d), was = current.conditional.find(f => f.domain === d)
              return (
                <div key={d} className={`dt-row ${!now ? 'gone' : ''} ${fwdChanged.has(d) && now ? 'edited' : ''}`}>
                  <span className="mono name">{d}</span>
                  <span className="mono">{was && now && was.servers !== now.servers && <s className="dim">{was.servers}</s>} {(now ?? was)!.servers}</span>
                  <span className="dt-act">
                    {writable && now && <button className="icon-btn" title="Edit" onClick={() => setAddingFwd({ domain: d, servers: now.servers, editing: true })}><IconEdit width={14} /></button>}
                    {writable && (now
                      ? <button className="icon-btn" title="Remove" onClick={() => edit({ kind: 'forward', domain: d, servers: null })}><IconTrash width={14} /></button>
                      : <button className="icon-btn" title="Keep it" onClick={() => edit({ kind: 'forward', domain: d, servers: was!.servers })}><IconClose width={14} /></button>)}
                  </span>
                </div>
              )
            })}
            {!draft.conditional.length && !current.conditional.length && <div className="empty">Nothing forwarded: every name goes to the upstreams.</div>}
          </div>
        </Panel>

        <Panel title="Upstreams and blocking" className="dns-upstreams">
          <div className="kv"><span>Upstreams</span><b className="mono">{current.upstreams?.join(' · ') ?? "balsa's defaults: Cloudflare and Quad9, over DNS-over-TLS"}</b></div>
          <div className="kv"><span>Blocking</span><b>{current.blocking ? `${current.blocking.lists.join(', ')} · for ${Object.keys(current.blocking.groups).join(', ') || 'no client group'}` : 'off: no lists'}</b></div>
          <div className="kv"><span>Asked at</span><b className="mono">{dns.server ?? '—'}{dns.public ? ` · internet: ${dns.public}` : ''}</b></div>
          <p className="sec-note">Lists, client groups and upstreams are edited in the file itself{dnsFile ? <> (<span className="mono">{dnsFile}</span>)</> : null}.</p>
        </Panel>
      </div>

      {staging && dnsFile && (
        <StageModal title={title()} body={body()} demo={snap.cluster.demo}
          changes={[{ path: dnsFile, content: next, before: file?.content ?? '' }]} before={file?.content ?? ''}
          onClose={() => setStaging(false)} onDone={() => { setEdits(new Map()); onStaged() }} />
      )}
    </div>
  )
}

/** The draft's records, with the ones it removes, and what changed ones were. */
function mergeRows(before: DNSRecord[], after: DNSRecord[]) {
  const b = new Map(before.map(r => [r.name, r]))
  const rows: { r: DNSRecord; was?: string; gone?: boolean }[] = after.map(r => ({ r, was: b.has(r.name) && b.get(r.name)!.value !== r.value ? b.get(r.name)!.value : undefined }))
  for (const r of before) if (!after.some(x => x.name === r.name)) rows.push({ r, gone: true })
  return rows.sort((x, y) => byName(x.r.name, y.r.name))
}

function splitMark(a?: Answer) {
  const lan = a?.lan.addrs ?? [], pub = a?.public?.addrs ?? []
  if (!a?.public || a.public.error || !lan.length) return null
  if (a.public.nx) return <em>LAN only</em>
  if (lan.join() !== pub.join()) return <em className="holo-text">split</em>
  return null
}

function splitNote(h: { host: string; lan: boolean }, a: Answer | undefined, ingress: string | undefined, rec?: DNSRecord): { label: string; tone: 'ok' | 'warn' | 'dim' | 'holo'; why: string } | null {
  if (!a) return null
  const pub = a.public?.addrs ?? [], lan = a.lan.addrs ?? []
  if (h.lan && (pub.some(isPrivate) || (!!ingress && pub.includes(ingress)))) {
    return rec
      ? { label: 'leaks', tone: 'warn', why: 'Public DNS still publishes this LAN-only name with a private address. With the local record, the public one can go.' }
      : { label: 'public record', tone: 'warn', why: 'This LAN-only name is in public DNS with a private address. A local record here lets it come out of public DNS.' }
  }
  if (ingress && lan.includes(ingress)) return { label: h.lan ? 'LAN' : 'split', tone: 'ok', why: `The LAN reaches it directly, at ${ingress}.` }
  if (!h.lan && lan.length && lan.join() === pub.join()) return { label: 'hairpin', tone: 'dim', why: 'The LAN gets the public address: its traffic goes out to the router and back in. A local record keeps it inside.' }
  if (a.lan.nx) return { label: 'no answer', tone: 'warn', why: 'Blocky has no address for it.' }
  return null
}

function RecordForm({ init, snap, taken, onCancel, onSave }: {
  init: { name: string; value: string; editing?: boolean }; snap: Snapshot; taken: string[]
  onCancel: () => void; onSave: (name: string, value: string, was?: string) => void
}) {
  const [name, setName] = useState(init.name)
  const [value, setValue] = useState(init.value)
  const n = name.trim().toLowerCase().replace(/\.$/, '')
  const issues = [...(name ? nameIssues(n) : []), ...(value ? recordIssues(value) : []), ...(n !== init.name && taken.includes(n) ? [`${n}: there's a record for it already`] : [])]
  // Where a name usually points: the ingress, or a LoadBalancer.
  const targets = (snap.services ?? []).filter(s => s.type === 'LoadBalancer' && s.addresses?.length)
    .map(s => ({ ip: s.addresses![0], label: s.namespace === 'kube-system' && s.name.startsWith('traefik') ? `ingress (${s.name})` : `${s.namespace}/${s.name}` }))
  return (
    <div className="fw-form dns-form">
      <div className="row2">
        <label className="field"><span className="f-label">Name<i>and its subdomains</i></span>
          <input value={name} autoFocus={!init.editing} placeholder={`nas.home.arpa, wiki.${snap.cluster.domain || 'example.com'}`} spellCheck={false} onChange={e => setName(e.target.value)} />
        </label>
        <label className="field"><span className="f-label">Answer<i>addresses, or CNAME(name)</i></span>
          <input value={value} placeholder="192.0.2.30" spellCheck={false} onChange={e => setValue(e.target.value)} />
        </label>
      </div>
      {targets.length > 0 && (
        <div className="chips">
          {targets.map(t => <button key={t.ip + t.label} className={`chip ${value === t.ip ? 'on' : ''}`} onClick={() => setValue(t.ip)}>{t.label} · {t.ip}</button>)}
        </div>
      )}
      {issues.map(i => <div key={i} className="issue error">✕ {i}</div>)}
      <div className="modal-actions">
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" disabled={!n || !value.trim() || issues.length > 0} onClick={() => onSave(n, value.replace(/\s*,\s*/g, ','), init.editing ? init.name : undefined)}>
          {init.editing ? 'Change' : 'Add'}
        </button>
      </div>
    </div>
  )
}

function ForwardForm({ init, onCancel, onSave }: {
  init: { domain: string; servers: string; editing?: boolean }; onCancel: () => void; onSave: (domain: string, servers: string, was?: string) => void
}) {
  const [domain, setDomain] = useState(init.domain)
  const [servers, setServers] = useState(init.servers)
  const d = domain.trim().toLowerCase().replace(/\.$/, '')
  const issues = [...(domain ? nameIssues(d) : []), ...(servers ? serverIssues(servers) : [])]
  return (
    <div className="fw-form dns-form">
      <div className="row2">
        <label className="field"><span className="f-label">Domain</span>
          <input value={domain} autoFocus={!init.editing} placeholder="lan, 1.168.192.in-addr.arpa" spellCheck={false} onChange={e => setDomain(e.target.value)} />
        </label>
        <label className="field"><span className="f-label">Resolvers<i>comma separated</i></span>
          <input value={servers} placeholder="192.0.2.1" spellCheck={false} onChange={e => setServers(e.target.value)} />
        </label>
      </div>
      {issues.map(i => <div key={i} className="issue error">✕ {i}</div>)}
      <div className="modal-actions">
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" disabled={!d || !servers.trim() || issues.length > 0} onClick={() => onSave(d, servers.replace(/\s*,\s*/g, ','), init.editing ? init.domain : undefined)}>
          {init.editing ? 'Change' : 'Add'}
        </button>
      </div>
    </div>
  )
}

/** A hostname that wraps after its dots, not in the middle of a label. */
function dotBreaks(name: string) {
  const parts = name.split('.')
  return parts.map((p, i) => <Fragment key={i}>{p}{i < parts.length - 1 && <>.<wbr /></>}</Fragment>)
}
