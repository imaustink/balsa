import { useState } from 'react'
import { deviceAction, type DeviceActionName, type NetClient, type NetDevice, type NetPort, type RepoState, type Snapshot } from '../lib/api'
import { findDevice, firmwareBody, firmwareChanges, firmwareTitle, stagedFirmware, stagedFor } from '../lib/firmware'
import { ago, fmtBytes } from '../lib/model'
import {
  canNetwork, deviceKind, deviceTone, fmtRate, fmtSpeed, fmtUptime, pending, requestLabel, waiting,
} from '../lib/network'
import { Panel, Pill } from '../ui/hud'
import { IconNetwork, IconWarn } from '../ui/icons'
import { StageModal } from '../ui/StageModal'

interface Ask { device: NetDevice; action: DeviceActionName; port?: NetPort }

/** The LAN: the internet link, and each switch, access point and gateway
 *  with its ports and clients, as the network's operator last saw them.
 *  Restart, firmware upgrade and PoE cycling are requests to the operator.
 *  Firmware updates go through git when the device's object is in the repo
 *  (Repo.devicesPath): a pull request setting spec.firmware.version. */
export function Network({ snap, repo, open, onOpen, onStaged }: {
  snap: Snapshot; repo?: RepoState | null; open?: string; onOpen: (id: string | null) => void; onStaged?: () => void
}) {
  const lan = snap.network
  const acts = canNetwork(snap)
  const [ask, setAsk] = useState<Ask | null>(null)
  const [updating, setUpdating] = useState<NetDevice[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ key: string; ok: boolean; text: string } | null>(null)

  if (!lan) {
    return (
      <div className="page">
        <div className="page-head"><div><div className="eyebrow">Network</div><h1>Network</h1></div></div>
        <Panel className="empty-panel">
          <div className="empty-icon"><IconNetwork width={40} /></div>
          <p>The console doesn't read the network's devices: no operator keeps them in the cluster, or it isn't pointed at them (<span className="mono">BALSA_NETWORK_DEVICES</span>).</p>
        </Panel>
      </div>
    )
  }

  // Firmware through git: which devices' objects are in the repo, and which
  // have an update waiting to merge.
  const files = repo?.devices ?? []
  const canStage = !!(snap.cluster.repo.writable && snap.cluster.repo.devicesPath)
  const staged = stagedFirmware(repo?.proposals ?? [], snap.cluster.repo, files)
  const offered = (d: NetDevice) => !!(d.upgradable && d.upgradeTo)
  const inRepo = (d: NetDevice) => !!snap.cluster.repo.devicesPath && !!findDevice(files, d)
  const updatable = (d: NetDevice) => canStage && offered(d) && inRepo(d) && !stagedFor(staged, d) && d.firmware?.version !== d.upgradeTo
  const updates = lan.devices.filter(updatable)
  const stage = updating ? firmwareChanges(files, updating) : null

  const nodes = new Set((snap.nodes ?? []).map(n => n.name))
  const key = (d: NetDevice) => `${d.namespace ?? ''}/${d.id}`
  const run = async (a: Ask) => {
    setBusy(true); setResult(null)
    try {
      setResult({ key: key(a.device), ok: true, text: await deviceAction(a.device, a.action, a.port?.idx) })
      setAsk(null)
    } catch (e) {
      setResult({ key: key(a.device), ok: false, text: (e as Error).message })
    } finally { setBusy(false) }
  }
  const confirmText = (a: Ask) => {
    const d = a.device
    if (a.action === 'restart') return `Restart ${d.name}. ${deviceKind(d) === 'Gateway' ? 'The whole LAN loses the internet' : `Everything behind it loses the network`} for a minute or two.`
    if (a.action === 'upgrade') return `Upgrade ${d.name}'s firmware from ${d.version ?? '?'} to ${d.upgradeTo ?? 'the latest'}. It restarts when it's done: everything behind it loses the network for a few minutes.`
    const who = a.port?.clients?.map(c => c.node ?? c.name ?? c.mac).join(', ')
    return `Cut PoE power on ${d.name} port ${a.port?.idx}${a.port?.name ? ` (${a.port.name})` : ''} and turn it back on${who ? `: ${who} loses power and starts again` : ''}.`
  }

  const wan = lan.wan
  return (
    <div className="page net-page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Network · {lan.devices.length} device{lan.devices.length === 1 ? '' : 's'} · {lan.wired} wired, {lan.wireless} wireless clients</div>
          <h1>Network</h1>
        </div>
        {updates.length > 1 && (
          <button className="primary" onClick={() => setUpdating(updates)} title={updates.map(d => `${d.name} → ${d.upgradeTo}`).join('\n')}>
            Update all <span className="dim">{updates.length}</span>
          </button>
        )}
      </div>

      {wan && (
        <Panel title={<><i className={`net-led t-${wan.up ? 'ok' : 'bad'}`} /> Internet</>} right={<span className="dim">{wan.isp ?? ''}</span>} className="wan-card">
          <div className="insp-stats wan-stats">
            <div><span>Status</span><b style={{ color: wan.up ? 'var(--ok)' : 'var(--bad)' }}>{wan.up ? 'up' : 'down'}</b></div>
            <div><span>Download</span><b className="mono">{fmtRate(wan.downloadBps)}</b></div>
            <div><span>Upload</span><b className="mono">{fmtRate(wan.uploadBps)}</b></div>
            <div><span>Latency</span><b className="mono">{wan.latencyMs !== undefined ? `${wan.latencyMs} ms` : '—'}</b></div>
            <div><span>Address</span><b className="mono">{wan.ip ?? '—'}</b></div>
            <div><span>Availability</span><b className="mono">{wan.availability ? `${wan.availability}%` : '—'}</b></div>
            <div><span>Uptime</span><b className="mono">{fmtUptime(wan.uptime)}</b></div>
          </div>
        </Panel>
      )}

      <div className="net-devices">
        {lan.devices.map(d => {
          const k = key(d)
          const on = open === k
          const tone = deviceTone(d)
          const upgrading = waiting(d, 'upgrade')
          const restarting = waiting(d, 'restart')
          return (
            <section key={k} className={`panel net-dev ${on ? 'open' : ''}`} data-device={d.id}>
              <button className="net-dev-head" onClick={() => onOpen(on ? null : k)} aria-expanded={on}>
                <i className={`net-led t-${tone}`} title={d.state ?? 'never observed'} />
                <span className="net-dev-name">
                  <b>{d.name}</b>
                  <em>{deviceKind(d)}{d.model ? ` · ${d.model}` : ''}</em>
                </span>
                <span className="mono dim">{d.ip ?? ''}</span>
                <span className="net-fw">
                  <span className="mono">{d.version ?? '—'}</span>
                  {d.upgradable && <Pill tone="warn" title={`firmware ${d.upgradeTo} is available`}>{d.upgradeTo ? `→ ${d.upgradeTo}` : 'upgrade'}</Pill>}
                </span>
                <span className="mono dim r">{d.state && d.state !== 'Connected' ? d.state.toLowerCase() : fmtUptime(d.uptime)}</span>
              </button>
              {!d.ready && d.message && <div className="err-line"><IconWarn width={15} /> {d.message}</div>}
              <FirmwareLine d={d} staged={stagedFor(staged, d)?.proposal} stagedVersion={stagedFor(staged, d)?.version}
                update={updatable(d) ? () => setUpdating([d]) : undefined}
                now={offered(d) && !inRepo(d) && acts ? () => { setAsk({ device: d, action: 'upgrade' }); setResult(null) } : undefined}
                busy={busy || !!upgrading} />
              {d.requests?.map(r => (
                <div key={r.name} className={`net-req ${pending(r) ? 't-busy' : r.result === 'Failed' ? 't-bad' : 't-ok'}`}>
                  <i className="net-led" />
                  <span>{requestLabel(r.name)}</span>
                  <span className="dim">{pending(r) ? 'asked for, waiting for the operator' : `${r.result?.toLowerCase()}${r.message ? `: ${r.message}` : ''}`}</span>
                  {r.time && <span className="dim mono r">{ago(r.time)}</span>}
                </div>
              ))}

              {on && (
                <div className="net-dev-body">
                  <div className="kv"><span>MAC</span><b className="mono">{d.mac}</b></div>
                  {d.observedAt && <div className="kv"><span>Seen</span><b>{ago(d.observedAt)}</b></div>}
                  {acts && (
                    <div className="node-actions">
                      <button disabled={busy || !!restarting} className={`act bad${ask && key(ask.device) === k && ask.action === 'restart' ? ' on' : ''}`}
                        onClick={() => { setAsk({ device: d, action: 'restart' }); setResult(null) }}>Restart</button>
                    </div>
                  )}

                  {!!d.ports?.length && (
                    <div className="net-ports">
                      <h3>Ports</h3>
                      {d.ports.map(p => {
                        const asked = waiting(d, `power-cycle-port.${p.idx}`)
                        return (
                          <div key={p.idx} className={`net-port ${p.up ? '' : 'down'}`}>
                            <span className="mono net-idx">{p.idx}</span>
                            <i className={`net-led t-${p.up ? 'ok' : 'unknown'}`} />
                            <span className="grow">
                              <span>{p.name ?? `Port ${p.idx}`}</span>
                              {p.clients?.map(c => <Client key={c.mac} c={c} node={!!c.node && nodes.has(c.node)} />)}
                            </span>
                            <span className="mono dim">{p.up ? fmtSpeed(p.speed) : 'down'}</span>
                            <span className="mono dim net-poe">{p.poe ? (p.poe.mode === 'off' ? 'PoE off' : `PoE ${p.poe.powerW ? `${p.poe.powerW} W` : ''}`) : ''}</span>
                            {acts && p.poe && p.poe.mode !== 'off' && (
                              <button className="small-btn" disabled={busy || !!asked} title={asked ? 'asked for; waiting for the operator' : 'Cut PoE power on this port and turn it back on'}
                                onClick={() => { setAsk({ device: d, action: 'power-cycle-port', port: p }); setResult(null) }}>
                                {asked ? 'Cycling…' : 'Power cycle'}
                              </button>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  )}

                  {!!d.clients?.length && (
                    <div className="net-ports">
                      <h3>Wireless clients <span className="dim">{d.clients.length}</span></h3>
                      {d.clients.map(c => (
                        <div key={c.mac} className="net-port">
                          <span className="grow"><Client c={c} node={!!c.node && nodes.has(c.node)} /></span>
                          <span className="mono dim">{c.essid ?? ''}</span>
                          <span className={`mono net-signal ${(c.signal ?? 0) < -75 ? 'weak' : ''}`}>{c.signal ? `${c.signal} dBm` : ''}</span>
                          <span className="mono dim" title="received · sent">{c.rxBytes !== undefined ? `↓${fmtBytes(c.rxBytes)} ↑${fmtBytes(c.txBytes ?? 0)}` : ''}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {ask && key(ask.device) === k && (
                <div className={`confirm-box ${ask.action === 'upgrade' ? '' : 'danger'}`}>
                  <p>{confirmText(ask)}</p>
                  <div className="modal-actions">
                    <button onClick={() => setAsk(null)} disabled={busy}>Cancel</button>
                    <button className={ask.action === 'upgrade' ? 'primary' : 'danger'} disabled={busy} onClick={() => run(ask)}>
                      {busy ? <><span className="spinner" /> Working…</> : ask.action === 'restart' ? 'Restart' : ask.action === 'upgrade' ? 'Upgrade now' : 'Power cycle'}
                    </button>
                  </div>
                </div>
              )}
              {result?.key === k && <div className={result.ok ? 'ok-line' : 'err-line'}>{!result.ok && <IconWarn width={15} />} {result.text}</div>}
            </section>
          )
        })}
        {lan.devices.length === 0 && <div className="empty">No devices.</div>}
      </div>
      {acts && snap.cluster.demo && <p className="insp-note holo-text">Demo: nothing real happens; the page shows what would.</p>}
      {updating && stage && (
        <StageModal title={firmwareTitle(stage.devices)} body={firmwareBody(stage.devices)} demo={snap.cluster.demo}
          changes={stage.changes} onClose={() => setUpdating(null)} onDone={() => onStaged?.()} />
      )}
    </div>
  )
}

/** A device's firmware: what git asks for and how the operator says it
 *  goes, an update waiting to merge, and the ways to install one offered. */
function FirmwareLine({ d, staged, stagedVersion, update, now, busy }: {
  d: NetDevice; staged?: { number: number; url: string }; stagedVersion?: string
  update?: () => void; now?: () => void; busy: boolean
}) {
  const fw = d.firmware
  if (!staged && !fw && !update && !now) return null
  const tone = staged ? 'holo' : fw?.status === 'True' ? 'ok' : fw?.reason === 'Upgrading' ? 'busy' : fw ? 'warn' : 'busy'
  return (
    <div className={`net-fw-line t-${tone}`}>
      <span className="grow">
        {staged
          ? <><Pill tone="holo">staged</Pill> Firmware {stagedVersion}: <a href={staged.url} target="_blank" rel="noreferrer">pull request #{staged.number}</a> is waiting to merge</>
          : fw
            ? <>Firmware in git: <b className="mono">{fw.version}</b>{fw.message && <span className="dim"> · {fw.message}</span>}</>
            : <>Firmware <b className="mono">{d.upgradeTo}</b> is available</>}
      </span>
      {update && <button className="small-btn primary" onClick={update} title={`Open a pull request setting spec.firmware.version to ${d.upgradeTo}`}>Update</button>}
      {now && <button className="small-btn" disabled={busy} onClick={now} title="Ask the operator to install it now (not through git)">Upgrade now</button>}
    </div>
  )
}

function Client({ c, node }: { c: NetClient; node: boolean }) {
  return (
    <span className="net-client" title={`${c.mac}${c.ip ? ` · ${c.ip}` : ''}`}>
      {node ? <b className="net-node">{c.node}</b> : <span>{c.name ?? c.mac}</span>}
      {c.ip && <span className="mono dim">{c.ip}</span>}
    </span>
  )
}
