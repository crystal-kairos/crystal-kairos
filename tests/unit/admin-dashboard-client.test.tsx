import React from 'react'
import { describe, it, expect } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { AdminDashboardClient, type AdminDashboardStats } from '@/components/admin/AdminDashboardClient'
import { buildActivityEventHref, formatDashboardEventTime, shortEntityId } from '@/lib/domain/admin-dashboard'

const baseStats: AdminDashboardStats = {
  pendingReceiptsCount: 3,
  disbursementsDueCount: 2,
  activeMembersCount: 40,
  newMembersCount: 0,
  activeGroupsCount: 1,
  pendingApplicationsCount: 4,
  pendingProfileChangesCount: 5,
  recentActions: [
    {
      id: 'evt-1',
      timestamp: '2026-12-08T13:05:00Z',
      adminName: 'Ada Staff',
      action: 'PAYMENT.CONFIRMED',
      entityType: 'Payment',
      entityId: '7a1c3c2e-1111-4000-8000-000000000000',
      affectedMember: 'CK-0001',
      outcome: 'SUCCESS',
      href: buildActivityEventHref('evt-1'),
    },
  ],
}

describe('admin dashboard helpers (UF-06)', () => {
  it('links to the activity page filtered to the event', () => {
    expect(buildActivityEventHref('abc-123')).toBe('/admin/activity?q=abc-123')
  })

  it('shortens long ids and shows Lagos time', () => {
    expect(shortEntityId('7a1c3c2e-1111-4000-8000-000000000000')).toBe('7a1c3c2e…')
    expect(shortEntityId('PAY-0001')).toBe('PAY-0001')
    expect(shortEntityId(null)).toBeNull()
    // 13:05 UTC = 14:05 in Lagos (UTC+1)
    expect(formatDashboardEventTime('2026-12-08T13:05:00Z')).toMatch(/14:05/)
  })
})

describe('AdminDashboardClient (UF-06)', () => {
  it('shows no hard-coded system health card or identity-document wording', () => {
    render(<AdminDashboardClient stats={baseStats} />)
    expect(screen.queryByText(/system health/i)).toBeNull()
    expect(screen.queryByText(/operational/i)).toBeNull()
    expect(screen.queryByText(/last checked/i)).toBeNull()
    expect(screen.queryByText(/identity documents/i)).toBeNull()
    expect(screen.queryByText(/kyc/i)).toBeNull()
  })

  it('links each queue row to its review page', () => {
    render(<AdminDashboardClient stats={baseStats} />)
    expect(screen.getByText('Payment Receipts').closest('a')?.getAttribute('href')).toBe('/admin/verification')
    expect(screen.getByText('Pending Applications').closest('a')?.getAttribute('href')).toBe(
      '/admin/members?status=pending',
    )
    expect(screen.getByText('Profile Changes').closest('a')?.getAttribute('href')).toBe('/admin/profile-changes')
    expect(screen.getByRole('link', { name: 'Start Queue Processing' }).getAttribute('href')).toBe('/admin/verification')
  })

  it('makes every recent action a link to the activity log', () => {
    render(<AdminDashboardClient stats={baseStats} />)
    const list = screen.getByTestId('recent-admin-actions')
    const link = within(list).getByRole('link')
    expect(link.getAttribute('href')).toBe('/admin/activity?q=evt-1')
    expect(within(link).getByText('PAYMENT.CONFIRMED')).toBeTruthy()
    expect(within(link).getByText('Ada Staff')).toBeTruthy()
  })

  it('hides the recent actions panel for staff without audit access', () => {
    render(<AdminDashboardClient stats={{ ...baseStats, recentActions: null }} />)
    expect(screen.queryByText('Recent Admin Actions')).toBeNull()
  })

  it('only shows a weekly growth figure when members were approved this week', () => {
    const { rerender } = render(<AdminDashboardClient stats={baseStats} />)
    expect(screen.queryByText(/this week/)).toBeNull()
    rerender(<AdminDashboardClient stats={{ ...baseStats, newMembersCount: 2 }} />)
    expect(screen.getByText('+2 approved this week')).toBeTruthy()
  })
})
