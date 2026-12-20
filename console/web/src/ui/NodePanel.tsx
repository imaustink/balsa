import { useMemo, useState } from 'react'
import { nodeAction, type Node, type NodeActionName, type RepoState, type Snapshot } from '../lib/api'
import { fmtBytes, fmtCPU } from '../lib/model'
import { canPower, powerCycleBy, powerOnBy, powerWays } from '../lib/network'
import { canAct, dedicatedBy, newestKernels, nextRun, nodeUpdate, readRun, rollablePlan, setRun, stagedRolls, toneHue } from '../lib/nodes'
import { StageModal } from './StageModal'
import { IconClose, IconWarn } from './icons'

interface Props {
  snap: Snapshot
  repo: RepoState | null
  name: string
  onClose: () => void
  onStaged: () => void
}

/** What each action does, said before it's done. */
const ACTIONS: Record<Exclude<NodeActionName, 'upgrade'>, { label: string; confirm: (n: Node, moving: number) => string; danger?: boolean }> = {
  cordon: { label: 'Cordon', confirm: n => `Stop scheduling new pods on ${n.name}. What runs there keeps running.` },
  uncordon: { label: 'Uncordon', confirm: n => `Let pods be scheduled on ${n.name} again.` },
  drain: {
    label: 'Drain', danger: true,
    confirm: n => `Cordon ${n.name} and evict its pods (not per-node ones). Disruption budgets are respected: a pod one would break stays, and you can drain again.`,
  },
  reboot: {
    label: 'Reboot', danger: true,
    confirm: (n, moving) => `Restart ${n.name} now, cleanly (systemd), from a short privileged Job on it.${moving ? ` It isn't drained: ${moving === 1 ? 'its pod goes' : `its ${moving} pods go`} down with it.` : ''} It stays cordoned if it was.`,
  },
  shutdown: {
    label: 'Shut down', danger: true,
    confirm: (n, moving) => `Power ${n.name} off, cleanly.${n.power?.can?.includes('power-on')
      ? ' Power on, here, brings it back.'
      : ' Nothing here brings it back: only its power button.'}${notDrained(moving)}`,
  },
  'power-cycle': {
    label: 'Power cycle', danger: true,
    confirm: (n, moving) => `Cut ${n.name}'s power and turn it back on: it ${powerCycleBy(n)}. The OS isn't shut down first: for a node that's hung, not one that answers (reboot that).${n.ready ? notDrained(moving) : ''}`,
  },
  'power-on': {
    label: 'Power on',
    confirm: n => `Power ${n.name} on: the console ${powerOnBy(n)}.`,
  },
}

const notDrained = (moving: number) => moving ? ` It isn't drained: ${moving === 1 ? 'its pod goes' : `its ${moving} pods go`} down with it.` : ''

/** One node: what it runs, how up to date it is, and what can be done to
 *  it: straight away (cordon, drain, reboot, run its OS upgrade again), or
 *  through a pull request (roll an OS upgrade across every node). */
export function NodePanel({ snap, repo, name, onClose, onStaged }: Props) {
  const node = snap.nodes?.find(n => n.name === name)
  const newest = useMemo(() => newestKernels(snap.nodes ?? []), [snap.nodes])
  const acts = canAct(snap)
  const power = canPower(snap)
  const [confirm, setConfirm] = useState<NodeActionName | null>(null)
  const [confirmPlan, setConfirmPlan] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [roll, setRoll] = useState(false)

  if (!node) {
    return (
      <aside className="inspector node-panel">
        <header className="insp-head"><div><div className="eyebrow">Node</div><h2>{name}</h2></div>
          <button className="icon-btn" onClick={onClose} title="Close (Esc)"><IconClose /></button></header>
        <p className="insp-note">This node isn't in the cluster any more.</p>
      </aside>
    )
  }
  const up = nodeUpdate(node, newest)
  const pods = (snap.pods ?? []).filter(p => p.node === node.name)
  const moving = pods.filter(p => !p.perNode && p.status !== 'completed').length
  const plans = snap.upgrades?.plans ?? []
  const rollPlan = rollablePlan(snap)
  const rolls = stagedRolls(repo?.proposals ?? [], snap.cluster.repo)

  const run = async (action: NodeActionName, plan?: string) => {
    setBusy(true); setResult(null)
    try {
      setResult({ ok: true, text: await nodeAction(node.name, action, plan) })
      setConfirm(null)
    } catch (e) {
      setResult({ ok: false, text: (e as Error).message })
    } finally { setBusy(false) }
  }
  const ask = (a: NodeActionName, plan?: string) => { setConfirm(a); setConfirmPlan(plan); setResult(null) }

  const state = !node.ready ? 'not ready' : node.unschedulable ? (moving ? 'cordoned' : 'drained') : 'ready'
  return (
    <aside className="inspector node-panel" style={{ '--hue': toneHue[up.tone] } as React.CSSProperties}>
      <div className="insp-glow" />
      <header className="insp-head">
        <div>
          <div className="eyebrow">Node · {node.ip}{node.roles?.length ? ` · ${node.roles.filter(r => r !== 'master').join(', ')}` : ''}</div>
          <h2>{node.name}</h2>
        </div>
        <button className="icon-btn" onClick={onClose} title="Close (Esc)"><IconClose /></button>
      </header>

      <div className="insp-stats">
        <div><span>State</span><b style={{ color: state === 'ready' ? 'var(--ok)' : state === 'not ready' ? 'var(--bad)' : 'var(--warn)' }}>{state}</b></div>
        <div><span>Pods</span><b>{pods.length}</b></div>
        <div><span>CPU</span><b>{fmtCPU(node.cpu.capacity)}</b></div>
        <div><span>Memory</span><b>{fmtBytes(node.memory.capacity)}</b></div>
      </div>

      <section className="insp-sec">
        <h3>System <span>{node.arch}</span></h3>
        <div className="kv"><span>OS</span><b>{node.os}</b></div>
        <div className="kv"><span>Kernel</span><b className="mono">{node.kernel}{up.behind && <em className="warn-text"> · others run {up.behind}</em>}</b></div>
        <div className="kv"><span>k3s</span><b className="mono">{node.kubelet}</b></div>
        {node.taints?.length ? (
          <div className="kv"><span>Taints</span><b className="mono">{node.taints.map(t => `${t.key}${t.value ? '=' + t.value : ''}:${t.effect}`).join(', ')}
            {dedicatedBy(node) && <em> · not in the cluster's CPU and memory totals</em>}</b></div>
        ) : null}
      </section>

      <section className="insp-sec">
        <h3>Updates <span className={`upd-chip t-${up.tone}`}>{up.label}</span></h3>
        {!node.upgrades?.length && (
          <p className="insp-note">
            {snap.upgrades ? 'No upgrade Plan selects this node.' : <>No system-upgrade-controller here: the console can't tell whether this node is up to date. balsa's <span className="mono">system-upgrade-controller</span> component runs OS and k3s upgrades as Plans.</>}
          </p>
        )}
        {node.upgrades?.map(u => {
          const plan = plans.find(p => p.name === u.plan)
          const others = (plan?.applying ?? []).filter(n => n !== node.name)
          return (
            <div key={u.plan} className={`upd-row t-${u.state}`}>
              <i className="upd-dot" />
              <div className="grow">
                <div><b>{u.kind === 'os' ? 'OS packages' : 'k3s'}</b> <span className="mono dim">{u.version}</span></div>
                <div className="dim small">
                  {u.state === 'current' ? 'has had the latest run' : u.state === 'applying' ? 'upgrading now' : others.length ? `waiting: ${others.join(', ')} first` : 'waiting its turn'}
                  {' · '}<span className="mono">{u.plan}</span>{plan ? ` · ${plan.current}/${plan.nodes.length} nodes current` : ''}
                </div>
              </div>
              {acts && u.kind === 'os' && u.state !== 'applying' && (
                <button className="small-btn" disabled={busy} onClick={() => ask('upgrade', u.plan)}
                  title="Run this Plan on this node again, now (in its turn, if another node is upgrading)">Update now</button>
              )}
            </div>
          )
        })}
        {node.rebootRequired && (
          <div className="upd-row t-reboot">
            <i className="upd-dot" />
            <div className="grow"><div><b>Reboot pending</b></div><div className="dim small">an update needs it; kured reboots the node in its maintenance window, one node at a time</div></div>
            {acts && <button className="small-btn" disabled={busy} onClick={() => ask('reboot')}>Reboot now</button>}
          </div>
        )}
        {node.rebootRequired === undefined && node.upgrades?.length ? <p className="insp-note">No kured on this node: the console can't tell whether it waits for a reboot.</p> : null}

        {rollPlan && rollPlan.nodes.includes(node.name) && (
          <div className="roll">
            <div className="roll-bar" aria-label={`${rollPlan.current} of ${rollPlan.nodes.length} nodes current`}>
              {rollPlan.nodes.map(n => {
                const s = snap.nodes?.find(x => x.name === n)?.upgrades?.find(u => u.plan === rollPlan.name)?.state ?? 'pending'
                return <i key={n} className={`t-${s}${n === node.name ? ' me' : ''}`} title={`${n}: ${s}`} />
              })}
            </div>
            <div className="dim small">
              {rollPlan.applying?.length ? `rolling: ${rollPlan.applying.join(', ')} upgrading now` : `${rollPlan.current} of ${rollPlan.nodes.length} nodes have had the latest OS run`}
            </div>
            {rolls.length > 0
              ? <div className="dim small">a rolling upgrade waits for review: {rolls.map(p => <a key={p.number} href={p.url} target="_blank" rel="noreferrer">#{p.number}</a>)}</div>
              : snap.cluster.repo.writable && (
                <button className="act roll-btn" disabled={!!rollPlan.applying?.length} onClick={() => setRoll(true)}
                  title={rollPlan.applying?.length ? "Wait for this run to finish: changing a Plan mid-run kills its Job" : 'A pull request: once merged, every node upgrades, one at a time'}>
                  Roll an OS upgrade across all {rollPlan.nodes.length} nodes
                </button>
              )}
          </div>
        )}
      </section>

      {acts && (
        <section className="insp-sec">
          <h3>Actions <span>straight to the cluster, not through git</span></h3>
          <div className="node-actions">
            {(node.unschedulable ? ['uncordon', 'drain'] as const : ['cordon', 'drain'] as const).map(a => (
              <button key={a} disabled={busy} className={`act${confirm === a ? ' on' : ''}`} onClick={() => ask(a)}>{ACTIONS[a].label}</button>
            ))}
            <button disabled={busy} className={`act bad${confirm === 'reboot' ? ' on' : ''}`} onClick={() => ask('reboot')}>Reboot</button>
            <button disabled={busy} className={`act bad${confirm === 'shutdown' ? ' on' : ''}`} onClick={() => ask('shutdown')}>Shut down</button>
          </div>
        </section>
      )}

      {node.power && (
        <section className="insp-sec">
          <h3>Power <span>from outside the node</span></h3>
          {powerWays(node).map(([k, v]) => <div key={k} className="kv"><span>{k}</span><b className={k === 'MAC' ? 'mono' : undefined}>{v}</b></div>)}
          {node.power.poe?.requested && (
            <div className="upd-row t-applying power-pending">
              <i className="upd-dot" />
              <div className="grow"><div><b>Power cycle asked for</b></div><div className="dim small">waiting for the network's operator to cycle port {node.power.poe.port}</div></div>
            </div>
          )}
          {power && !!node.power.can?.length && (
            <div className="node-actions">
              {!node.ready && node.power.can.includes('power-on') && (
                <button disabled={busy} className={`act${confirm === 'power-on' ? ' on' : ''}`} onClick={() => ask('power-on')}>Power on</button>
              )}
              {node.power.can.includes('power-cycle') && (
                <button disabled={busy || !!node.power.poe?.requested} className={`act bad${confirm === 'power-cycle' ? ' on' : ''}`} onClick={() => ask('power-cycle')}>Power cycle</button>
              )}
            </div>
          )}
        </section>
      )}

      {confirm && (
        <div className={`confirm-box ${confirm !== 'upgrade' && ACTIONS[confirm].danger ? 'danger' : ''}`}>
          <p>{confirm === 'upgrade'
            ? `Run ${confirmPlan} on ${node.name} again: an apt dist-upgrade${plans.find(p => p.name === confirmPlan)?.cordon ? ', cordoned while it runs' : ''}. It never reboots; kured does, in its window, if the update needs it.`
            : ACTIONS[confirm].confirm(node, moving)}</p>
          <div className="modal-actions">
            <button onClick={() => setConfirm(null)} disabled={busy}>Cancel</button>
            <button className={confirm === 'upgrade' || !ACTIONS[confirm].danger ? 'primary' : 'danger'} disabled={busy} onClick={() => run(confirm, confirmPlan)}>
              {busy ? <><span className="spinner" /> Working…</> : confirm === 'upgrade' ? 'Update now' : ACTIONS[confirm].label}
            </button>
          </div>
        </div>
      )}
      {result && <div className={result.ok ? 'ok-line' : 'err-line'}>{!result.ok && <IconWarn width={15} />} {result.text}</div>}
      {(acts || (power && node.power)) && snap.cluster.demo && <p className="insp-note holo-text">Demo: nothing real happens; the grid shows what would.</p>}

      {roll && rollPlan && (() => {
        const file = repo?.upgrades
        const before = file?.content ?? ''
        const run = nextRun(readRun(before))
        return (
          <StageModal title={`Roll an OS upgrade across the nodes (${run})`} demo={snap.cluster.demo}
            body={`Sets \`nodesOs.run\` to \`${run}\`: system-upgrade-controller runs \`${rollPlan.name}\` (apt dist-upgrade) on all ${rollPlan.nodes.length} nodes again, one at a time. Nothing reboots; kured reboots nodes that need it in its window.\n\nMerge it only while no upgrade Job runs: changing a Plan mid-run kills its Job.`}
            changes={[{ path: snap.cluster.repo.upgradesFile!, content: setRun(before, run), before }]} before={before}
            onClose={() => setRoll(false)} onDone={() => onStaged()} />
        )
      })()}
    </aside>
  )
}
