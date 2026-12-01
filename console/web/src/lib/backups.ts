import type { BackupJob, Backups, BackupTarget } from './api'

// Backups: what's copied out to object storage, by which controller, and
// whether it's keeping up.

export type BackupState = 'ok' | 'failing' | 'late' | 'never' | 'suspended'

export const CONTROLLERS: Record<string, string> = {
  longhorn: 'Longhorn',
  'cloudnative-pg': 'CloudNativePG',
  cronjob: 'CronJob',
}
export const controllerLabel = (c: string) => CONTROLLERS[c] ?? c

const H = 3600_000

/** The cron fields that matter, from five (Kubernetes, Longhorn) or six
 *  (CloudNativePG: seconds first). */
function fields(cron: string) {
  const f = cron.replace(/\s*\(suspended\)$/, '').trim().split(/\s+/)
  if (f.length === 6) f.shift()
  if (f.length !== 5) return null
  const [min, hour, dom, mon, dow] = f
  return { min, hour, dom, mon, dow }
}

/** About how often a schedule runs, in ms. */
export function every(cron: string): number {
  const at = cron.replace(/\s*\(suspended\)$/, '').trim()
  const macro: Record<string, number> = { '@hourly': H, '@daily': 24 * H, '@midnight': 24 * H, '@weekly': 7 * 24 * H, '@monthly': 31 * 24 * H, '@yearly': 366 * 24 * H, '@annually': 366 * 24 * H }
  if (at in macro) return macro[at]
  const f = fields(at)
  if (!f) return 24 * H
  if (f.mon !== '*') return 366 * 24 * H
  if (f.dom !== '*') return 31 * 24 * H
  if (f.dow !== '*') return 7 * 24 * H
  if (f.hour === '*') return H
  const step = /^\*\/(\d+)$/.exec(f.hour)
  if (step) return +step[1] * H
  if (f.hour.includes(',')) return (24 / f.hour.split(',').length) * H
  return 24 * H
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const pad = (n: string) => n.padStart(2, '0')

/** A schedule in words: "daily at 02:30", "every 6 hours", ... The cron
 *  itself when it's anything fancier. */
export function describeSchedule(cron: string): string {
  if (!cron) return 'no schedule'
  const suspended = /\(suspended\)$/.test(cron)
  const at = cron.replace(/\s*\(suspended\)$/, '').trim()
  const say = (s: string) => (suspended ? `${s}, suspended` : s)
  const macro: Record<string, string> = { '@hourly': 'hourly', '@daily': 'daily at 00:00', '@midnight': 'daily at 00:00', '@weekly': 'weekly, Sun 00:00', '@monthly': 'monthly, on the 1st', '@yearly': 'yearly', '@annually': 'yearly' }
  if (at in macro) return say(macro[at])
  const f = fields(at)
  if (!f) return say(at)
  const num = /^\d+$/
  if (f.mon !== '*' || f.dom !== '*') return say(at)
  if (f.hour === '*' && num.test(f.min)) return say(f.dow === '*' ? `hourly at :${pad(f.min)}` : at)
  const step = /^\*\/(\d+)$/.exec(f.hour)
  if (step && num.test(f.min)) return say(f.dow === '*' ? `every ${step[1]} hours` : at)
  if (!num.test(f.hour) || !num.test(f.min)) return say(at)
  const time = `${pad(f.hour)}:${pad(f.min)}`
  if (f.dow === '*') return say(`daily at ${time}`)
  if (num.test(f.dow) && +f.dow < 7) return say(`weekly, ${DAYS[+f.dow]} ${time}`)
  return say(at)
}

/** How a job is doing. Late: no success in over twice its interval. */
export function jobState(j: BackupJob, now = Date.now()): BackupState {
  if (j.error) return 'failing'
  if (/\(suspended\)$/.test(j.schedule ?? '')) return 'suspended'
  if (!j.lastSuccess) return 'never'
  const ago = now - Date.parse(j.lastSuccess)
  if (ago > 2 * every(j.schedule ?? '') + H) return 'late'
  return 'ok'
}

const RANK: Record<BackupState, number> = { failing: 0, late: 1, never: 2, suspended: 3, ok: 4 }

/** The worst state of some jobs. */
export function worst(states: BackupState[]): BackupState {
  return states.reduce<BackupState>((w, s) => (RANK[s] < RANK[w] ? s : w), 'ok')
}

export const stateHue = (s: BackupState) => ({ ok: 152, failing: 352, late: 40, never: 40, suspended: 220 }[s])

export const stateWord = (s: BackupState) => ({ ok: 'ok', failing: 'failing', late: 'late', never: 'not yet run', suspended: 'suspended' }[s])

/** What a job backs up, in words. */
export function jobWhat(j: BackupJob) {
  switch (j.kind) {
    case 'database': return `Postgres ${j.name}`
    case 'volume': return `volume ${j.name}`
    case 'snapshot': return j.name
  }
  return j.name
}

/** Where a job's copies go. */
export function jobWhere(j: BackupJob, targets: BackupTarget[]) {
  const t = targets.find(t => t.id === j.target)
  const bucket = t ? t.bucket : j.target || '?'
  return `s3://${bucket}/${j.path ?? ''}`
}

/** The jobs whose data lives in a namespace. */
export const jobsIn = (b: Backups | undefined, ns: string) => (b?.jobs ?? []).filter(j => j.namespace === ns)

/** A controller and the target it copies to: one link in the picture. */
export interface Uplink { key: string; controller: string; namespace: string; target: string; jobs: BackupJob[]; state: BackupState }

export function uplinks(b: Backups | undefined, now = Date.now()): Uplink[] {
  const out = new Map<string, Uplink>()
  for (const j of b?.jobs ?? []) {
    // A CronJob is its own controller: its link starts at the pods.
    const key = j.controller === 'cronjob' ? `cronjob:${j.namespace}/${j.name}>${j.target}` : `${j.controller}:${j.controllerNamespace}>${j.target}`
    let u = out.get(key)
    if (!u) out.set(key, u = { key, controller: j.controller, namespace: j.controllerNamespace, target: j.target ?? '', jobs: [], state: 'ok' })
    u.jobs.push(j)
  }
  for (const u of out.values()) u.state = worst(u.jobs.map(j => jobState(j, now)))
  return [...out.values()]
}

/** The newest success among some jobs. */
export function lastSuccess(jobs: BackupJob[]): string | undefined {
  return jobs.map(j => j.lastSuccess).filter((t): t is string => !!t).sort().pop()
}
