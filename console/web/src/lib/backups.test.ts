import { describe, expect, it } from 'vitest'
import type { BackupJob, Backups } from './api'
import { controllerLabel, describeSchedule, every, jobState, jobsIn, jobWhat, jobWhere, lastSuccess, stateHue, stateWord, uplinks, worst } from './backups'
import { buildUnits, issues } from './model'
import { app, pod, snapshot } from '../test/fixtures'

const H = 3600_000
const NOW = Date.parse('2026-11-30T12:00:00Z')
const job = (o: Partial<BackupJob> = {}): BackupJob => ({
  controller: 'longhorn', controllerNamespace: 'longhorn-system', kind: 'volume', namespace: 'wiki', name: 'wiki-data',
  target: 'b', path: 'longhorn/', schedule: '0 5 * * *', lastSuccess: '2026-11-30T05:01:00Z', ...o,
})

describe('schedules', () => {
  it.each([
    ['0 5 * * *', 'daily at 05:00'],
    ['0 30 2 * * *', 'daily at 02:30'], // six fields: seconds first
    ['15 * * * *', 'hourly at :15'],
    ['0 0 */6 * * *', 'every 6 hours'],
    ['0 30 2 * * 0', 'weekly, Sun 02:30'],
    ['@daily', 'daily at 00:00'],
    ['@weekly', 'weekly, Sun 00:00'],
    ['0 5 1 * *', '0 5 1 * *'], // monthly: as is
    ['0 5,17 * * *', '0 5,17 * * *'],
    ['30 4 * * * (suspended)', 'daily at 04:30, suspended'],
    ['nonsense', 'nonsense'],
    ['', 'no schedule'],
  ])('%s: %s', (cron, words) => expect(describeSchedule(cron)).toBe(words))

  it.each([
    ['0 5 * * *', 24 * H], ['0 30 2 * * *', 24 * H], ['15 * * * *', H], ['0 */6 * * *', 6 * H],
    ['0 5,17 * * *', 12 * H], ['0 3 * * 0', 7 * 24 * H], ['0 3 1 * *', 31 * 24 * H], ['0 3 1 1 *', 366 * 24 * H],
    ['@hourly', H], ['@monthly', 31 * 24 * H], ['what', 24 * H],
  ])('every(%s)', (cron, ms) => expect(every(cron)).toBe(ms))
})

describe('jobState', () => {
  it('ok, late, never, failing, suspended', () => {
    expect(jobState(job(), NOW)).toBe('ok')
    expect(jobState(job({ lastSuccess: '2026-11-28T05:00:00Z' }), NOW)).toBe('late') // over two days for a daily one
    expect(jobState(job({ lastSuccess: undefined }), NOW)).toBe('never')
    expect(jobState(job({ error: 'boom' }), NOW)).toBe('failing')
    expect(jobState(job({ schedule: '0 5 * * * (suspended)', lastSuccess: undefined }), NOW)).toBe('suspended')
    // An hourly one is late sooner.
    expect(jobState(job({ schedule: '0 * * * *', lastSuccess: '2026-11-30T08:00:00Z' }), NOW)).toBe('late')
  })
  it('the worst of several; colors and words', () => {
    expect(worst(['ok', 'late', 'suspended'])).toBe('late')
    expect(worst(['ok', 'failing', 'never'])).toBe('failing')
    expect(worst([])).toBe('ok')
    expect(stateHue('failing')).toBe(352)
    expect(stateHue('ok')).toBe(152)
    expect(stateWord('never')).toBe('not yet run')
  })
})

describe('words', () => {
  it('controllers, what, where', () => {
    expect(controllerLabel('cloudnative-pg')).toBe('CloudNativePG')
    expect(controllerLabel('velero')).toBe('velero')
    expect(jobWhat(job())).toBe('volume wiki-data')
    expect(jobWhat(job({ kind: 'database', name: 'wiki-postgres' }))).toBe('Postgres wiki-postgres')
    expect(jobWhat(job({ kind: 'snapshot', name: 'vault-snapshot' }))).toBe('vault-snapshot')
    expect(jobWhat(job({ kind: 'other', name: 'x' }))).toBe('x')
    const targets = [{ id: 'b', provider: 'Cloudflare R2', bucket: 'bkt' }]
    expect(jobWhere(job(), targets)).toBe('s3://bkt/longhorn/')
    expect(jobWhere(job({ target: 'gone', path: undefined }), targets)).toBe('s3://gone/')
    expect(jobWhere(job({ target: undefined }), [])).toBe('s3://?/longhorn/')
  })
})

describe('uplinks', () => {
  const b: Backups = {
    targets: [{ id: 'b', provider: 'S3', bucket: 'b' }, { id: 'c', provider: 'S3', bucket: 'c' }],
    jobs: [
      job(), job({ namespace: 'media', name: 'media-data', lastSuccess: '2026-11-30T11:00:00Z' }),
      job({ controller: 'cloudnative-pg', controllerNamespace: 'cnpg-system', kind: 'database', name: 'wiki-postgres', error: 'denied' }),
      job({ controller: 'longhorn', target: 'c', name: 'elsewhere' }),
      job({ controller: 'cronjob', controllerNamespace: 'vault', namespace: 'vault', kind: 'snapshot', name: 'vault-snapshot' }),
      job({ controller: 'cronjob', controllerNamespace: 'x', namespace: 'x', kind: 'snapshot', name: 'dump', lastSuccess: undefined }),
    ],
  }
  it('one per controller and bucket; a CronJob is its own', () => {
    const u = uplinks(b, NOW)
    expect(u.map(l => `${l.key} ${l.jobs.length} ${l.state}`)).toEqual([
      'longhorn:longhorn-system>b 2 ok',
      'cloudnative-pg:cnpg-system>b 1 failing',
      'longhorn:longhorn-system>c 1 ok',
      'cronjob:vault/vault-snapshot>b 1 ok',
      'cronjob:x/dump>b 1 never',
    ])
    expect(uplinks(undefined)).toEqual([])
  })
  it('jobs in a namespace; the newest success', () => {
    expect(jobsIn(b, 'wiki').map(j => j.name)).toEqual(['wiki-data', 'wiki-postgres', 'elsewhere'])
    expect(jobsIn(undefined, 'wiki')).toEqual([])
    expect(lastSuccess(b.jobs.slice(0, 2))).toBe('2026-11-30T11:00:00Z')
    expect(lastSuccess([job({ lastSuccess: undefined })])).toBeUndefined()
  })
})

describe('issues: backups', () => {
  const snap = snapshot({
    apps: [app({ name: 'wiki', namespace: 'wiki' }), app({ name: 'media', namespace: 'media' }), app({ name: 'ok', namespace: 'ok' })],
    pods: [pod({ namespace: 'wiki', name: 'w' }), pod({ namespace: 'media', name: 'm' }), pod({ namespace: 'ok', name: 'o' })],
  })
  const units = buildUnits(snap, [])
  it('a failing backup is bad; a late one is stuck; a healthy one is nothing', () => {
    const b: Backups = { targets: [], jobs: [
      job({ namespace: 'wiki', error: 'access denied' }),
      job({ namespace: 'media', name: 'media-data', lastSuccess: '2026-11-27T05:00:00Z' }),
      job({ namespace: 'ok', name: 'ok-data' }),
    ] }
    const { list } = issues(units, NOW, b)
    expect(list.map(i => `${i.unit.id} ${i.level} ${i.what}`)).toEqual([
      'media stuck backup of volume media-data late: last 3d ago',
      'wiki bad backup of volume wiki-data failing: access denied',
    ])
    expect(issues(units, NOW).list).toEqual([])
  })
  it('the app’s own trouble comes first', () => {
    const s = snapshot({ ...snap, pods: [pod({ namespace: 'wiki', name: 'w', status: 'crash', reason: 'CrashLoopBackOff' })] })
    const { list } = issues(buildUnits(s, []), NOW, { targets: [], jobs: [job({ namespace: 'wiki', error: 'x' })] })
    expect(list).toHaveLength(1)
    expect(list[0].what).toContain('CrashLoopBackOff')
  })
})
