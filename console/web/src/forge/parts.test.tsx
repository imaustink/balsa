import { fireEvent, render, screen } from '@testing-library/react'
import { DB_BACKUP } from './spec'
import { describe, expect, it, vi } from 'vitest'
import { spec } from '../test/fixtures'
import { Blueprint } from './Blueprint'
import { PALETTE } from './components'
import { Field, IssueLine, Seg, Stepper, Toggle } from './controls'
import { KindIcon } from './icons'

describe('controls', () => {
  it('Field: label, hint, issues; an error marks it bad', () => {
    const { container } = render(<Field label="Name" hint="a DNS label" issues={[{ field: 'name', msg: 'Required', level: 'error' }, { field: 'name', msg: 'Hm', level: 'warn' }]}><input /></Field>)
    expect(screen.getByText('Name')).toBeInTheDocument()
    expect(screen.getByText('a DNS label')).toBeInTheDocument()
    expect(screen.getByText('✕ Required')).toHaveClass('issue', 'error')
    expect(screen.getByText('! Hm')).toHaveClass('issue', 'warn')
    expect(container.firstChild).toHaveClass('bad')
    const ok = render(<Field label="X"><input /></Field>).container
    expect(ok.firstChild).not.toHaveClass('bad')
    render(<IssueLine i={{ field: 'x', msg: 'warned', level: 'warn' }} />)
    expect(screen.getByText('! warned')).toBeInTheDocument()
  })
  it('Seg: the current one is on; clicking picks', () => {
    const on = vi.fn()
    render(<Seg small value="b" onChange={on} options={[['a', 'A'], ['b', 'B']]} />)
    expect(screen.getByText('B')).toHaveClass('on')
    expect(screen.getByText('A').parentElement).toHaveClass('seg', 'small')
    fireEvent.click(screen.getByText('A'))
    expect(on).toHaveBeenCalledWith('a')
  })
  it('Toggle: a switch', () => {
    const on = vi.fn()
    const { rerender } = render(<Toggle on={false} onChange={on} />)
    const sw = screen.getByRole('switch')
    expect(sw).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(sw)
    expect(on).toHaveBeenCalledWith(true)
    rerender(<Toggle on onChange={on} disabled />)
    expect(screen.getByRole('switch')).toHaveClass('on')
    expect(screen.getByRole('switch')).toBeDisabled()
  })
  it('Stepper: steps within its bounds', () => {
    const on = vi.fn()
    const { rerender } = render(<Stepper value={1} min={1} max={2} onChange={on} />)
    fireEvent.click(screen.getByText('−'))
    fireEvent.click(screen.getByText('+'))
    expect(on.mock.calls).toEqual([[1], [2]])
    rerender(<Stepper value={2} min={1} max={2} onChange={on} />)
    fireEvent.click(screen.getByText('+'))
    expect(on).toHaveBeenLastCalledWith(2)
  })
})

describe('KindIcon', () => {
  it.each(PALETTE)('%s has a drawing', k => {
    const { container } = render(<KindIcon kind={k} width={11} />)
    expect(container.querySelector('svg')!.getAttribute('width')).toBe('11')
    expect(container.querySelector('svg')!.children.length).toBeGreaterThan(0)
  })
})

describe('Blueprint', () => {
  const text = (c: HTMLElement) => c.textContent ?? ''
  it('a bare app: a service and the deployment', () => {
    const { container } = render(<Blueprint spec={spec()} domain="example.com" hue={200} />)
    expect(text(container)).toContain('DEPLOYMENT · 1× · :8080')
    expect(text(container)).toContain('SERVICE · :80')
    expect(text(container)).not.toContain('INGRESS')
    expect(container.querySelectorAll('.bp-cube')).toHaveLength(1)
  })
  it('everything: website with sign-in, a load balancer, a database, volumes', () => {
    const s = spec({
      name: 'wiki', replicas: 5, hostMode: 'sub', host: 'docs', exposure: 'lan', sso: 'proxy',
      ports: [{ name: 'g', port: 7777, protocol: 'UDP', servicePort: '' }], lb: { enabled: true, address: '192.0.2.201', pool: '', ports: ['http', 'g'], preserveSourceIP: false },
      database: { enabled: true, instances: 3, size: '9Gi', backup: { ...DB_BACKUP } }, volumes: [{ name: 'data', size: '1Gi', mountPath: '/data', backup: '' }, { name: '', size: '2Gi', mountPath: '', backup: '' }],
    })
    const { container } = render(<Blueprint spec={s} domain="example.com" hue={200} />)
    const t = text(container)
    for (const want of ['docs.example.com', 'LAN ONLY', 'INGRESS · TLS · LAN · SSO PROXY', '192.0.2.201', '8080/tcp 7777/udp', 'LOADBALANCER · METALLB', 'POSTGRES · 9Gi · 3×', 'data · 1Gi → /data', 'volume · 2Gi → ?', 'SERVICE · :80 +1', 'DEPLOYMENT · 5×']) {
      expect(t).toContain(want)
    }
    expect(container.querySelectorAll('.bp-cube')).toHaveLength(5)
    expect(container.querySelectorAll('.spin-slow')).toHaveLength(1)
  })
  it('scaled to zero; a full hostname, public, OIDC; an LB without ports', () => {
    const s = spec({ replicas: 0, hostMode: 'full', hostname: 'a.example.org', sso: 'oidc', lb: { enabled: true, address: '', pool: '', ports: [], preserveSourceIP: false } })
    const t = text(render(<Blueprint spec={s} domain="example.com" hue={200} />).container)
    expect(t).toContain('SCALED TO ZERO')
    expect(t).toContain('a.example.org')
    expect(t).toContain('INTERNET')
    expect(t).toContain('OIDC')
    expect(t).toContain('auto · from pool')
    expect(t).toContain('no ports')
  })
  it('no name, no host: placeholders', () => {
    const t = text(render(<Blueprint spec={spec({ name: '', hostMode: 'sub', host: '' })} domain="example.com" hue={1} />).container)
    expect(t).toContain('app')
    expect(t).toContain('—')
  })
})
