import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Pill } from '../ui/hud'

describe('component test setup', () => {
  it('renders into happy-dom with jest-dom matchers', () => {
    render(<Pill tone="ok">live</Pill>)
    expect(screen.getByText('live')).toBeInTheDocument()
    expect(screen.getByText('live')).toHaveClass('pill-ok')
  })
})
