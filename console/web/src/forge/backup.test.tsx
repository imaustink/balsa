import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { demoSnap } from '../test/api'
import { spec as mkSpec, vctx } from '../test/fixtures'
import { addTo, buildTree, canAdd, nodeOfIssue, removalNote, removeNode, targets, walk, type Inet, type Node } from './components'
import { Prompt } from './Prompt'
import { DB_BACKUP, fromValues, render as renderYAML, toValues, validate, type Spec } from './spec'

const snap = demoSnap()
const ctx = { placed: true, canForward: false }
const tree = (sp: Spec) => buildTree(sp, [], 'example.com')
const find = (sp: Spec, id: string) => { let f: Node | undefined; walk(tree(sp), n => { if (n.id === id) f = n }); return f }
const withDB = (b: Partial<Spec['database']['backup']> = {}) => mkSpec({ database: { enabled: true, instances: 1, size: '5Gi', backup: { ...DB_BACKUP, ...b } } })
const withVol = (backup = '') => mkSpec({ volumes: [{ name: 'data', size: '1Gi', mountPath: '/data', backup }] })

describe('spec: backups in the app file', () => {
  it('reads them, with the chart’s defaults', () => {
    expect(fromValues({ database: { enabled: true } }).database.backup).toEqual(DB_BACKUP)
    expect(fromValues({ database: { enabled: true, backup: { enabled: false } } }).database.backup.enabled).toBe(false)
    expect(fromValues({ database: { enabled: true, backup: { schedule: '0 0 * * * *', retention: '7d' } } }).database.backup)
      .toEqual({ enabled: true, schedule: '0 0 * * * *', retention: '7d' })
    const v = fromValues({ volumes: { a: { size: '1Gi', mountPath: '/a', backup: true }, b: { size: '1Gi', mountPath: '/b', backup: 'weekly' }, c: { size: '1Gi', mountPath: '/c' } } })
    expect(v.volumes.map(x => x.backup)).toEqual(['backup', 'weekly', ''])
    expect(v.volumes[0].extra).toEqual({})
  })
  it('writes only what differs from the chart', () => {
    expect(toValues(withDB()).database).toEqual({ enabled: true, size: '5Gi' })
    expect(toValues(withDB({ enabled: false })).database).toEqual({ enabled: true, size: '5Gi', backup: { enabled: false } })
    expect(toValues(withDB({ schedule: '0 0 */6 * * *', retention: '7d' })).database)
      .toEqual({ enabled: true, size: '5Gi', backup: { schedule: '0 0 */6 * * *', retention: '7d' } })
    // Off: its schedule isn't worth writing.
    expect(toValues(withDB({ enabled: false, retention: '7d' })).database).toEqual({ enabled: true, size: '5Gi', backup: { enabled: false } })
    expect(toValues(withVol('backup')).volumes).toEqual({ data: { size: '1Gi', mountPath: '/data', backup: true } })
    expect(toValues(withVol('weekly')).volumes).toEqual({ data: { size: '1Gi', mountPath: '/data', backup: 'weekly' } })
    expect(toValues(withVol('')).volumes).toEqual({ data: { size: '1Gi', mountPath: '/data' } })
  })
  it('an edit keeps the keys the form doesn’t own, and comments', () => {
    const base = 'name: web\nimage: nginx:1.29\ndatabase:\n  enabled: true\n  backup:\n    remoteKey: backups/other # theirs\n'
    const sp = fromValues(parse(base))
    expect(renderYAML(sp, base)).toBe(base) // untouched
    const y = renderYAML({ ...sp, database: { ...sp.database, backup: { ...sp.database.backup, retention: '90d' } } }, base)
    expect(parse(y).database).toEqual({ enabled: true, backup: { remoteKey: 'backups/other', retention: '90d' } })
    expect(y).toContain('# theirs')
    const off = renderYAML({ ...sp, database: { ...sp.database, backup: { ...sp.database.backup, enabled: false } } }, base)
    expect(parse(off).database.backup).toEqual({ remoteKey: 'backups/other', enabled: false })
  })
  it.each([
    ['a five-field schedule', withDB({ schedule: '0 5 * * *' }), 'error dbbackup: Six fields'],
    ['a bad retention', withDB({ retention: '30' }), 'error dbbackup: Keep backups for'],
    ['a bad group', withVol('Nightly Backups'), 'error volbackup.0: A recurring job group'],
  ])('validate: %s', (_, sp, want) => {
    expect(validate(sp, vctx()).map(i => `${i.level} ${i.field}: ${i.msg}`).some(s => s.startsWith(want))).toBe(true)
  })
  it('validate: a backup that’s off isn’t checked', () => {
    expect(validate(withDB({ enabled: false, schedule: 'x' }), vctx()).filter(i => i.field === 'dbbackup')).toEqual([])
  })
})

describe('components: Backup', () => {
  it('hangs off the database and backed-up volumes', () => {
    expect(find(withDB(), 'backup:postgres')).toMatchObject({ kind: 'backup', title: 'daily at 02:30', lines: ['keeps 30d · WAL continuously'] })
    expect(find(withDB({ enabled: false }), 'backup:postgres')).toBeUndefined()
    expect(find(withVol('backup'), 'backup:volume:0')).toMatchObject({ kind: 'backup', index: 0, title: 'Longhorn', lines: ['group backup · nightly-backups'] })
    expect(find(withVol('weekly'), 'backup:volume:0')!.lines).toEqual(['group weekly'])
    expect(find(withVol(''), 'backup:volume:0')).toBeUndefined()
  })
  it('goes only on a database or a volume, once', () => {
    const sp = mkSpec({ database: { enabled: true, instances: 1, size: '5Gi', backup: { ...DB_BACKUP, enabled: false } }, volumes: [{ name: 'data', size: '1Gi', mountPath: '/d', backup: '' }] })
    expect(targets(sp, 'backup', tree(sp), ctx).map(n => n?.id)).toEqual(['postgres', 'volume:0'])
    expect(canAdd(sp, 'backup', tree(sp), ctx)).toEqual({ ok: false, why: "doesn't go on app" })
    expect(canAdd(withDB(), 'backup', find(withDB(), 'postgres')!, ctx)).toEqual({ ok: false, why: 'backed up already' })
    expect(canAdd(withVol('backup'), 'backup', find(withVol('backup'), 'volume:0')!, ctx)).toEqual({ ok: false, why: 'backed up already' })
  })
  it('adding: a database starts backed up; a backup on a volume joins group backup', () => {
    const bare = mkSpec()
    const pg = addTo(bare, {}, 'postgres', tree(bare), snap)
    expect(pg.spec.database.backup).toEqual(DB_BACKUP)
    const off = withDB({ enabled: false, schedule: '', retention: '' })
    const r = addTo(off, {}, 'backup', find(off, 'postgres')!, snap)
    expect(r).toMatchObject({ id: 'backup:postgres', spec: { database: { backup: DB_BACKUP } } })
    const kept = withDB({ enabled: false, schedule: '0 0 3 * * *' })
    expect(addTo(kept, {}, 'backup', find(kept, 'postgres')!, snap).spec.database.backup.schedule).toBe('0 0 3 * * *')
    const v = withVol('')
    const rv = addTo(v, {}, 'backup', find(v, 'volume:0')!, snap)
    expect(rv.id).toBe('backup:volume:0')
    expect(rv.spec.volumes[0].backup).toBe('backup')
    expect(v.volumes[0].backup).toBe('') // a copy
  })
  it('removing: off, the rest kept; issues land on it', () => {
    const r = removeNode(withDB({ retention: '7d' }), {}, find(withDB(), 'backup:postgres')!)
    expect(r.spec.database).toMatchObject({ enabled: true, backup: { enabled: false, retention: '7d' } })
    expect(removeNode(withVol('backup'), {}, find(withVol('backup'), 'backup:volume:0')!).spec.volumes[0].backup).toBe('')
    expect(removalNote(find(withDB(), 'backup:postgres')!)).toMatch(/stay there/)
    expect(nodeOfIssue({ field: 'dbbackup', msg: '', level: 'error' }, withDB())).toBe('backup:postgres')
    expect(nodeOfIssue({ field: 'volbackup.0', msg: '', level: 'error' }, withVol())).toBe('backup:volume:0')
  })
})

describe('Prompt: Backup', () => {
  function show(nodeId: string, sp: Spec, mode: 'add' | 'edit' = 'edit') {
    const onSave = vi.fn<(s: Spec, i: Inet) => void>()
    render(<Prompt mode={mode} nodeId={nodeId} spec={sp} inet={{}} snap={snap} vctx={vctx()} editingApp
      rowsFor={() => []} fwdIssues={() => []} onSave={onSave} onCancel={vi.fn()} />)
    return { onSave, user: userEvent.setup(), saved: () => onSave.mock.calls.at(-1)![0] }
  }
  it('the database’s: a preset, or a schedule of its own; how long it keeps them; where they go', async () => {
    const { user, saved } = show('backup:postgres', withDB())
    expect(screen.getByText('CONFIGURE · Backup')).toBeInTheDocument()
    expect(screen.getByText(/To Cloudflare R2, s3:\/\/example-backups, under/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'every 6 hours' }))
    expect(screen.getByDisplayValue('0 0 */6 * * *')).toBeInTheDocument()
    const keep = screen.getByDisplayValue('30d')
    await user.clear(keep)
    await user.type(keep, '4w')
    expect(screen.getByText(/any moment in the last 4w/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Done' }))
    expect(saved().database.backup).toEqual({ enabled: true, schedule: '0 0 */6 * * *', retention: '4w' })
  })
  it('a schedule of its own is described, and a bad one stops it', async () => {
    const { user, onSave } = show('backup:postgres', withDB())
    const cron = screen.getByDisplayValue('0 30 2 * * *')
    await user.clear(cron)
    await user.type(cron, '0 15 3 * * 1')
    expect(screen.getAllByText('weekly, Mon 03:15').length).toBeGreaterThan(0) // the title, and the hint
    await user.clear(cron)
    await user.type(cron, '0 3 * * *')
    await user.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.getByText(/Six fields, seconds first/)).toBeInTheDocument()
    expect(onSave).not.toHaveBeenCalled()
  })
  it('a volume’s: the group, Longhorn’s jobs here, where it goes', async () => {
    const { user, saved } = show('backup:volume:0', withVol('backup'))
    expect(screen.getByText(/nightly-backups \(daily at 05:00, keeps 7 backups\)/)).toBeInTheDocument()
    expect(screen.getByText(/web-data/)).toBeInTheDocument()
    const g = screen.getByDisplayValue('backup')
    await user.clear(g)
    await user.type(g, 'Weekly')
    await user.click(screen.getByRole('button', { name: 'Done' }))
    expect(saved().volumes[0].backup).toBe('weekly')
  })
  it('a volume’s group, emptied: the default group, and the prompt stays', async () => {
    const { user, saved } = show('backup:volume:0', withVol('weekly'))
    await user.clear(screen.getByDisplayValue('weekly'))
    expect(screen.getByPlaceholderText('backup')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Done' }))
    expect(saved().volumes[0].backup).toBe('backup')
  })
  it('no bucket known: says where it would go', () => {
    render(<Prompt mode="edit" nodeId="backup:postgres" spec={withDB()} inet={{}} snap={demoSnap({ backups: undefined })} vctx={vctx()} editingApp
      rowsFor={() => []} fwdIssues={() => []} onSave={vi.fn()} onCancel={vi.fn()} />)
    expect(screen.getByText(/backups\.s3 in the cluster config/)).toBeInTheDocument()
  })
  it('the database’s own prompt says whether it’s backed up', () => {
    show('postgres', withDB({ enabled: false }))
    expect(screen.getByText(/Not backed up: add a Backup to it/)).toBeInTheDocument()
  })
})
