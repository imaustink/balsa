// Firmware updates through git: the network's device objects live in a
// folder of the config repo (Repo.devicesPath), possibly several to a file
// (unifi-export writes one multi-document file). An update sets
// spec.firmware.version on a Device document, keeping the rest of the file
// as it is, and unifi-operator installs it once Argo CD syncs the change.
import { isMap, parseAllDocuments, Scalar, type Document } from 'yaml'
import type { AppFile, NetDevice, Proposal, Repo } from './api'
import { styleOf } from './yaml'

/** A Device document in a file. */
export interface DeviceDoc { namespace?: string; name: string; index: number; version?: string }

/** The device as the console keys it: namespace/name. */
export const deviceKey = (d: { namespace?: string; id: string }) => `${d.namespace ?? ''}/${d.id}`

function docs(content: string): Document[] | null {
  const all = parseAllDocuments(content)
  if (!Array.isArray(all) || all.some(d => d.errors.length)) return null
  return all
}

/** The Device documents of a (multi-document) YAML file. Not YAML: none. */
export function deviceDocs(content: string): DeviceDoc[] {
  const out: DeviceDoc[] = []
  docs(content)?.forEach((doc, index) => {
    const js = doc.toJS() as { kind?: unknown; metadata?: { name?: unknown; namespace?: unknown }; spec?: { firmware?: { version?: unknown } } } | null
    if (!js || typeof js !== 'object' || js.kind !== 'Device' || typeof js.metadata?.name !== 'string') return
    const ns = js.metadata.namespace
    const v = js.spec?.firmware?.version
    out.push({ name: js.metadata.name, namespace: typeof ns === 'string' ? ns : undefined, index, version: v === undefined || v === null ? undefined : String(v) })
  })
  return out
}

/** A document is the device's: the same name, and the same namespace (or
 *  none, when Argo CD's destination gives it one). */
const isDevice = (doc: DeviceDoc, d: { namespace?: string; id: string }) =>
  doc.name === d.id && (!doc.namespace || !d.namespace || doc.namespace === d.namespace)

export interface Located { file: AppFile; doc: DeviceDoc }

/** Where the device's object is in the repo's device files, if it's there. */
export function findDevice(files: AppFile[], d: { namespace?: string; id: string }): Located | null {
  for (const file of files) {
    const doc = deviceDocs(file.content).find(x => isDevice(x, d))
    if (doc) return { file, doc }
  }
  return null
}

/** The file with spec.firmware.version set on these Device documents (by
 *  index), comments and everything else kept. */
export function setFirmware(content: string, versions: Map<number, string>): string {
  const all = docs(content)
  if (!all) throw new Error('the device file is not YAML')
  for (const i of versions.keys()) if (!all[i]) throw new Error(`no Device at document ${i + 1}`)
  // Documents left alone are kept as they were, byte for byte: only the
  // changed ones are written again, each in its own flow style.
  return all.map((doc, i) => {
    const text = content.slice(i === 0 ? 0 : start(doc), i === all.length - 1 ? content.length : start(all[i + 1]))
    const v = versions.get(i)
    if (v === undefined) return text
    if (!isMap(doc.contents)) throw new Error(`no Device at document ${i + 1}`)
    const s = new Scalar(v)
    s.type = 'QUOTE_DOUBLE' // "7.2" stays a string
    doc.setIn(['spec', 'firmware', 'version'], s)
    let out = doc.toString(styleOf(text))
    // The writer puts a blank line before a document's trailing comment;
    // keep the file's own spacing.
    if (doc.comment) {
      const first = '#' + doc.comment.split('\n')[0]
      const at = out.lastIndexOf('\n\n' + first)
      if (at >= 0 && !text.includes('\n\n' + first)) out = out.slice(0, at) + out.slice(at + 1)
    }
    return out
  }).join('')
}

const start = (d: Document) => d.range?.[0] ?? 0

export interface FirmwareChange { path: string; before: string; content: string }

/** One change per file: each device to the firmware it's offered. Devices
 *  not in the repo are left out. */
export function firmwareChanges(files: AppFile[], devices: NetDevice[]): { changes: FirmwareChange[]; devices: NetDevice[] } {
  const byFile = new Map<string, { file: AppFile; versions: Map<number, string> }>()
  const done: NetDevice[] = []
  for (const d of devices) {
    const at = findDevice(files, d)
    if (!at || !d.upgradeTo) continue
    const e = byFile.get(at.file.path) ?? { file: at.file, versions: new Map() }
    e.versions.set(at.doc.index, d.upgradeTo)
    byFile.set(at.file.path, e)
    done.push(d)
  }
  const changes = [...byFile.values()].map(({ file, versions }) => ({ path: file.path, before: file.content, content: setFirmware(file.content, versions) }))
  return { changes, devices: done }
}

/** A pull request's title and description for these updates. */
export function firmwareTitle(devices: NetDevice[]) {
  if (devices.length === 1) return `Update ${devices[0].name} firmware to ${devices[0].upgradeTo}`
  return `Update firmware on ${devices.length} devices`
}
export function firmwareBody(devices: NetDevice[]) {
  return [
    'Sets `spec.firmware.version` on each device:',
    '',
    ...devices.map(d => `- ${d.name}: ${d.version ?? '?'} → ${d.upgradeTo}`),
    '',
    'Once Argo CD syncs this, the network operator installs the firmware the controller offers, once.',
    'Each device restarts when it is done: what is behind it loses the network for a few minutes.',
  ].join('\n')
}

export interface StagedFirmware { proposal: Proposal; version: string }

/** Open pull requests that set a device's firmware, by deviceKey: a
 *  version that differs from the device file as it is. */
export function stagedFirmware(proposals: Proposal[], repo: Repo, files: AppFile[]): Map<string, StagedFirmware> {
  const out = new Map<string, StagedFirmware>()
  const dir = repo.devicesPath
  if (!dir) return out
  for (const p of proposals) {
    for (const c of p.changes) {
      if (!c.path.startsWith(dir + '/') || c.delete || !c.content) continue
      const now = deviceDocs(files.find(f => f.path === c.path)?.content ?? '')
      for (const doc of deviceDocs(c.content)) {
        const was = now.find(x => x.name === doc.name && x.namespace === doc.namespace)?.version
        if (doc.version && doc.version !== was) out.set(`${doc.namespace ?? ''}/${doc.name}`, { proposal: p, version: doc.version })
      }
    }
  }
  return out
}

/** The device's staged firmware update, if there is one. */
export function stagedFor(staged: Map<string, StagedFirmware>, d: { namespace?: string; id: string }) {
  return staged.get(deviceKey(d)) ?? staged.get(`/${d.id}`)
}
