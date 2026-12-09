import React from 'react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { MembershipNumber } from '@/components/members/MembershipNumber'

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

describe('MembershipNumber component (UF-07)', () => {
  const writeText = vi.fn(async () => {})

  beforeEach(() => {
    writeText.mockClear()
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
  })

  it('shows the new number normally and the old number struck through with (old)', () => {
    render(
      <MembershipNumber
        number='CK-000042'
        legacyNumber='OLD-19-004'
        showLegacy
      />,
    )

    expect(screen.getByText('CK-000042')).toBeTruthy()
    const legacyEl = screen.getByText('OLD-19-004')
    expect(legacyEl.className).toContain('line-through')
    expect(screen.getByText('(old)')).toBeTruthy()
  })

  it('hides the old number when showLegacy is false', () => {
    render(
      <MembershipNumber
        number='CK-000042'
        legacyNumber='OLD-19-004'
        showLegacy={false}
      />,
    )

    expect(screen.getByText('CK-000042')).toBeTruthy()
    expect(screen.queryByText('OLD-19-004')).toBeNull()
    expect(screen.queryByText('(old)')).toBeNull()
  })

  it('shows only the new number when no legacy number exists', () => {
    render(
      <MembershipNumber number='CK-000042' legacyNumber={null} showLegacy />,
    )

    expect(screen.getByText('CK-000042')).toBeTruthy()
    expect(screen.queryByText('(old)')).toBeNull()
  })

  it('copies only the new number when copyable is enabled', async () => {
    render(
      <MembershipNumber
        number='CK-000042'
        legacyNumber='OLD-19-004'
        showLegacy
        copyable
      />,
    )

    const copyBtn = screen.getByRole('button', {
      name: /copy membership number/i,
    })
    fireEvent.click(copyBtn)

    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText).toHaveBeenCalledWith('CK-000042')
  })

  it('renders fallback text without a copy button when number is not assigned', () => {
    render(
      <MembershipNumber
        number={null}
        legacyNumber='OLD-19-004'
        showLegacy
        copyable
        fallback='Pending ID'
      />,
    )

    expect(screen.getByText('Pending ID')).toBeTruthy()
    expect(screen.getByText('OLD-19-004')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })
})
