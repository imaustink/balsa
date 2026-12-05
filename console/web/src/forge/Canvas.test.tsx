import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { spec as mkSpec } from '../test/fixtures'
import { Canvas } from './Canvas'
import { buildTree, inetRows, type Kind, type Node } from './components'
import type { Spec } from './spec'

const presets = [{ label: 'Website', hint: 'public HTTPS' }, { label: 'Worker', hint: 'no endpoints' }]

function show(o: { spec?: Spec; placed?: boolean; canForward?: boolean; locked?: boolean; issues?: Map<string, { errors: number; warns: number; first?: string }> } = {}) {
  const sp = o.spec ?? mkSpec({ memory: '' })
  const placed = o.placed ?? true
  const tree = placed ? buildTree(sp, inetRows(sp, {}, sp.lb.address, undefined, null), 'example.com') : null
  const p = { onAdd: vi.fn<(k: Kind, n: Node | null) => void>(), onEdit: vi.fn<(n: Node) => void>(), onPreset: vi.fn() }
  const r = render(<Canvas tree={tree} spec={sp} ctx={{ placed, canForward: o.canForward ?? true }} issues={o.issues ?? new Map()} locked={!!o.locked} presets={presets} {...p} />)
  return { ...p, ...r }
}

const item = (label: string) => screen.getByText(label, { selector: '.fp-text b' }).closest('button')!
const node = (label: RegExp | string) => screen.getAllByText(label, { selector: '.fn-text em' })[0].closest('.fnode') as HTMLElement
const dt = () => ({ setData: vi.fn(), effectAllowed: '', dropEffect: '' })

describe('Canvas: an empty grid', () => {
  it('asks for an app: drag one in, or a preset', () => {
    const p = show({ placed: false })
    expect(screen.getByText(/Drag an/)).toBeInTheDocument()
    fireEvent.click(screen.getByText('Worker'))
    expect(p.onPreset).toHaveBeenCalledWith(1)
    // only the App can be added
    expect(item('App')).toBeEnabled()
    expect(item('Website')).toBeDisabled()
    expect(within(item('Website')).getByText('add an app first')).toBeInTheDocument()
  })
  it('drag the App onto the grid', () => {
    const p = show({ placed: false })
    const d = dt()
    fireEvent.dragStart(item('App'), { dataTransfer: d })
    expect(d.setData).toHaveBeenCalledWith('application/x-balsa-kind', 'app')
    const empty = document.querySelector('.fempty')!
    expect(empty).toHaveClass('drop-ok')
    const grid = document.querySelector('.fgrid')!
    fireEvent.dragOver(grid, { dataTransfer: dt() })
    expect(grid).toHaveClass('over')
    fireEvent.dragLeave(grid, { target: grid })
    fireEvent.drop(grid, { dataTransfer: dt() })
    expect(p.onAdd).toHaveBeenCalledWith('app', null)
  })
  it('click the App in the palette: placed at once (one place for it)', () => {
    const p = show({ placed: false })
    fireEvent.click(item('App'))
    expect(p.onAdd).toHaveBeenCalledWith('app', null)
  })
})

describe('Canvas: an app', () => {
  const full = mkSpec({ hostMode: 'sub', lb: { enabled: true, address: '192.0.2.201', pool: '', ports: ['http'], preserveSourceIP: false }, memory: '' })

  it('draws its components, connected, with issue badges', () => {
    show({ spec: full, issues: new Map([['app', { errors: 2, warns: 0, first: 'An image is required' }], ['lb', { errors: 0, warns: 1, first: 'hm' }]]) })
    expect(document.querySelectorAll('.fnode')).toHaveLength(4) // app, website, lb, http
    // where the traffic comes from
    expect([...document.querySelectorAll('.fzone b')].map(b => b.textContent)).toEqual(['Internet', 'LAN'])
    // internet → website → app; LAN → lb → http → app
    expect(document.querySelectorAll('.fedges > path.traffic')).toHaveLength(5)
    expect([...document.querySelectorAll('.fcol-head')].map(h => h.textContent)).toEqual(['From', 'In through', 'Port', 'App'])
    const badge = node('App').querySelector('.fn-badge')!
    expect(badge).toHaveTextContent('2')
    expect(badge).toHaveClass('bad')
    expect(badge).toHaveAttribute('title', 'An image is required')
    expect(node('Load balancer').querySelector('.fn-badge')).toHaveTextContent('!')
  })

  it('click a component to configure it; Enter too', () => {
    const p = show({ spec: full })
    fireEvent.click(node('Website'))
    expect(p.onEdit).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'website' }))
    fireEvent.keyDown(node('App'), { key: 'Enter' })
    expect(p.onEdit).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'app' }))
  })

  it('palette items say why they can’t be added', () => {
    show({ spec: full })
    expect(within(item('Website')).getByText('has a website')).toBeInTheDocument()
    expect(within(item('App')).getByText('one per app file')).toBeInTheDocument()
    expect(within(item('Load balancer')).getByText('has a load balancer')).toBeInTheDocument()
    expect(item('Sign-in')).toBeEnabled()
  })

  it('while dragging, what takes it lights up and the rest dims; a drop adds it there', () => {
    const p = show({ spec: full })
    fireEvent.dragStart(item('Sign-in'), { dataTransfer: dt() })
    expect(document.querySelector('.fcanvas')).toHaveClass('is-active')
    expect(node('Website')).toHaveClass('drop-ok')
    expect(node('App')).toHaveClass('drop-no')
    // over something that can't take it: nothing
    const over = fireEvent.dragOver(node('App'), { dataTransfer: dt() })
    expect(over).toBe(true) // not prevented: no drop allowed
    fireEvent.drop(node('App'), { dataTransfer: dt() })
    expect(p.onAdd).not.toHaveBeenCalled()
    // over the website: allowed
    expect(fireEvent.dragOver(node('Website'), { dataTransfer: dt() })).toBe(false)
    expect(node('Website')).toHaveClass('over')
    fireEvent.dragLeave(node('Website'))
    expect(node('Website')).not.toHaveClass('over')
    fireEvent.drop(node('Website'), { dataTransfer: dt() })
    expect(p.onAdd).toHaveBeenCalledWith('signin', expect.objectContaining({ id: 'website' }))
  })

  it('a drop on the grid goes to the one place it fits; with several, nowhere', () => {
    const p = show({ spec: full })
    fireEvent.dragStart(item('Sign-in'), { dataTransfer: dt() })
    fireEvent.drop(document.querySelector('.fgrid')!, { dataTransfer: dt() })
    expect(p.onAdd).toHaveBeenCalledWith('signin', expect.objectContaining({ id: 'website' }))
    fireEvent.dragStart(item('Port'), { dataTransfer: dt() }) // app or lb
    expect(fireEvent.dragOver(document.querySelector('.fgrid')!, { dataTransfer: dt() })).toBe(true)
    fireEvent.dragEnd(item('Port'))
    expect(document.querySelector('.fcanvas')).not.toHaveClass('is-active')
  })

  it('a palette click with several places: pick mode, then click one; Escape cancels', () => {
    const p = show({ spec: full })
    fireEvent.click(item('Port'))
    expect(screen.getByText(/Pick where the/)).toBeInTheDocument()
    expect(item('Port')).toHaveClass('on')
    expect(node('Load balancer')).toHaveClass('drop-ok')
    expect(node('Website')).toHaveClass('drop-no')
    fireEvent.click(node('Website')) // can't take it: nothing
    expect(p.onAdd).not.toHaveBeenCalled()
    expect(p.onEdit).not.toHaveBeenCalled()
    fireEvent.click(node('Load balancer'))
    expect(p.onAdd).toHaveBeenCalledWith('port', expect.objectContaining({ id: 'lb' }))
    expect(screen.queryByText(/Pick where the/)).toBeNull()

    fireEvent.click(item('Port'))
    act(() => { fireEvent.keyDown(window, { key: 'Escape' }) })
    expect(screen.queryByText(/Pick where the/)).toBeNull()
    fireEvent.click(item('Port'))
    fireEvent.click(item('Port')) // again: off
    expect(screen.queryByText(/Pick where the/)).toBeNull()
    fireEvent.click(item('Port'))
    fireEvent.click(screen.getByRole('button', { name: 'cancel' }))
    expect(screen.queryByText(/Pick where the/)).toBeNull()
  })

  it('+ lists what a component takes, the ones that fit first, with why not', () => {
    const p = show({ spec: full })
    fireEvent.click(node('App').querySelector('.fn-add')!)
    const menu = document.querySelector('.fn-menu') as HTMLElement
    expect(within(menu).getByText('Add to web')).toBeInTheDocument()
    const rows = [...menu.querySelectorAll('button')]
    const firstOff = rows.findIndex(b => (b as HTMLButtonElement).disabled)
    expect(rows.slice(firstOff).every(b => (b as HTMLButtonElement).disabled)).toBe(true)
    expect(within(menu).getByText('has a website')).toBeInTheDocument()
    expect(node('App')).toHaveClass('menu-open')
    fireEvent.click(within(menu).getByText('Postgres'))
    expect(p.onAdd).toHaveBeenCalledWith('postgres', expect.objectContaining({ id: 'app' }))
    expect(document.querySelector('.fn-menu')).toBeNull()
    expect(p.onEdit).not.toHaveBeenCalled() // the + doesn't open the component
  })

  it('the menu closes on a click elsewhere, on Escape, or on + again', () => {
    show({ spec: full })
    const plus = node('App').querySelector('.fn-add')!
    fireEvent.click(plus)
    act(() => { window.dispatchEvent(new MouseEvent('click')) })
    expect(document.querySelector('.fn-menu')).toBeNull()
    fireEvent.click(plus)
    act(() => { fireEvent.keyDown(window, { key: 'Escape' }) })
    expect(document.querySelector('.fn-menu')).toBeNull()
    fireEvent.click(plus)
    fireEvent.click(plus)
    expect(document.querySelector('.fn-menu')).toBeNull()
  })

  it('components that take nothing have no +; locked: nothing can be added or opened', () => {
    const p = show({ spec: mkSpec({ memory: '', healthPath: '/h' }), locked: true })
    expect(node('Health check').querySelector('.fn-add')).toBeNull()
    expect(node('App').querySelector('.fn-add')).toBeNull()
    expect(item('Volume')).toBeDisabled()
    fireEvent.click(node('App'))
    fireEvent.keyDown(node('App'), { key: 'Enter' })
    expect(p.onEdit).not.toHaveBeenCalled()
  })

  it('a forward kept elsewhere is drawn locked', () => {
    const sp = mkSpec({ memory: '', ports: [{ name: 'g', port: 7, protocol: 'TCP', servicePort: '' }], lb: { enabled: true, address: '192.0.2.9', pool: '', ports: ['g'], preserveSourceIP: false } })
    const rows = inetRows(sp, {}, '192.0.2.9', { name: 'r', ready: true, forwards: [{ id: 'x', name: 'x', protocol: 'tcp', wanPort: '7', forwardIP: '192.0.2.9', enabled: true, ready: true }] }, null)
    render(<Canvas tree={buildTree(sp, rows, 'example.com')} spec={sp} ctx={{ placed: true, canForward: true }} issues={new Map()} locked={false} presets={presets} onAdd={vi.fn()} onEdit={vi.fn()} onPreset={vi.fn()} />)
    expect(node('Internet forward')).toHaveClass('is-locked')
    expect(node('Internet forward')).toHaveAttribute('title', 'Internet forward: kept elsewhere in git')
  })

  it('a forward with somewhere to go and the grid: pick mode takes a click on the grid for one on its own', () => {
    const p = show({ spec: full })
    fireEvent.click(item('Internet forward'))
    expect(screen.getByText(/or click the grid for one on its own/)).toBeInTheDocument()
    fireEvent.click(node('Port')) // http, on the load balancer: on it
    expect(p.onAdd).toHaveBeenLastCalledWith('forward', expect.objectContaining({ id: 'port:http' }))
    fireEvent.click(item('Internet forward'))
    fireEvent.click(document.querySelector('.fgrid')!)
    expect(p.onAdd).toHaveBeenLastCalledWith('forward', null)
    // dropped on the grid: on its own too
    fireEvent.dragStart(item('Internet forward'), { dataTransfer: dt() })
    fireEvent.drop(document.querySelector('.fgrid')!, { dataTransfer: dt() })
    expect(p.onAdd).toHaveBeenLastCalledWith('forward', null)
  })

  it('no app yet: a forward or a record can still go on the grid, and is drawn with where it leads', () => {
    const sp = mkSpec({ memory: '' })
    render(<Canvas tree={null} spec={sp} ctx={{ placed: false, canForward: true, canDNS: true }} issues={new Map()} locked={false} presets={presets}
      onAdd={vi.fn()} onEdit={vi.fn()} onPreset={vi.fn()}
      loose={[{ node: { id: 'loose:a', kind: 'dns', title: 'nas.example.com', lines: ['192.0.2.50'], children: [] }, dest: { title: '192.0.2.50', line: 'outside the cluster' } }]} />)
    expect(item('Internet forward')).toBeEnabled()
    expect(item('DNS record')).toBeEnabled()
    expect(item('Website')).toBeDisabled()
    expect(document.querySelector('.fempty')).toBeNull()
    expect(node('DNS record')).toHaveTextContent('nas.example.com')
    expect(document.querySelector('.fdest')).toHaveTextContent('192.0.2.50outside the cluster')
    expect([...document.querySelectorAll('.fcol-head')].map(h => h.textContent)).toEqual(['From', 'DNS', 'To'])
  })

  it('without router forwards, the palette says so', () => {
    show({ spec: full, canForward: false })
    expect(within(item('Internet forward')).getByText("the console can't write router forwards")).toBeInTheDocument()
  })
})
