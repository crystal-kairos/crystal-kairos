import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import {
  ActivityLogClient,
  SEARCH_DEBOUNCE_MS,
  buildActivityLogHref,
  type ActivityLogData,
} from '@/components/admin/ActivityLogClient'

const mockReplace = vi.fn()
const mockPush = vi.fn()

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    replace: mockReplace,
    push: mockPush,
    refresh: vi.fn(),
    prefetch: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
  }),
  usePathname: () => '/admin/activity',
}))

const sampleData: ActivityLogData = {
  events: [
    {
      id: 'evt-1',
      action: 'PAYMENT.CONFIRMED',
      entityType: 'Payment',
      entityId: 'pay-1',
      outcome: 'SUCCESS',
      metadata: null,
      beforeState: null,
      afterState: null,
      correlationId: 'corr-1',
      ipHash: null,
      userAgent: null,
      isSingleOperator: false,
      createdAt: '2026-12-08T10:00:00.000Z',
      actorRole: 'ADMIN',
      actor: {
        id: 'staff-1',
        name: 'Ops Admin',
        email: 'ops@example.test',
        role: 'ADMIN',
      },
      affectedUser: null,
    },
    {
      id: 'evt-2',
      action: 'RECONCILIATION.EXPORTED',
      entityType: 'BankReconciliation',
      entityId: 'rec-1',
      outcome: 'SUCCESS',
      metadata: null,
      beforeState: null,
      afterState: null,
      correlationId: 'corr-2',
      ipHash: null,
      userAgent: null,
      isSingleOperator: false,
      createdAt: '2026-12-08T09:00:00.000Z',
      actorRole: 'OWNER',
      actor: {
        id: 'owner-1',
        name: 'Society Owner',
        email: 'owner@example.test',
        role: 'OWNER',
      },
      affectedUser: null,
    },
  ],
  total: 40,
  page: 1,
  pageSize: 20,
  totalPages: 2,
}

describe('ActivityLogClient (UF-03)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mockReplace.mockReset()
    mockPush.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('omits the Search button, keeps Reset, and renders the classification select options', () => {
    render(<ActivityLogClient initialData={sampleData} />)

    expect(screen.queryByRole('button', { name: /^search$/i })).toBeNull()
    expect(screen.getByRole('button', { name: /reset/i })).toBeInTheDocument()

    const typeSelect = screen.getByLabelText(/filter by activity type/i)
    const optionLabels = Array.from(typeSelect.querySelectorAll('option')).map((o) => o.textContent)
    expect(optionLabels).toEqual(['All', 'Changes data', 'Read-only', 'Sign-in & security'])
  })

  it('debounces instant search by 300ms and writes q to the URL', () => {
    render(<ActivityLogClient initialData={sampleData} />)

    const searchInput = screen.getByLabelText(/search activity log/i)
    fireEvent.change(searchInput, { target: { value: 'corr' } })

    act(() => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS - 50)
    })
    expect(mockReplace).not.toHaveBeenCalled()

    // Typing again resets the debounce timer.
    fireEvent.change(searchInput, { target: { value: 'corr-1' } })
    act(() => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS - 50)
    })
    expect(mockReplace).not.toHaveBeenCalled()

    act(() => {
      vi.advanceTimersByTime(50)
    })
    expect(mockReplace).toHaveBeenCalledTimes(1)
    expect(mockReplace).toHaveBeenCalledWith('/admin/activity?q=corr-1', { scroll: false })
  })

  it('updates the URL immediately when changing classification or outcome and cancels pending search debounce', () => {
    render(<ActivityLogClient initialData={sampleData} />)

    const searchInput = screen.getByLabelText(/search activity log/i)
    fireEvent.change(searchInput, { target: { value: 'ops' } })

    const typeSelect = screen.getByLabelText(/filter by activity type/i)
    fireEvent.change(typeSelect, { target: { value: 'READ' } })

    expect(mockReplace).toHaveBeenCalledTimes(1)
    expect(mockReplace).toHaveBeenCalledWith('/admin/activity?q=ops&type=READ', { scroll: false })

    // Pending search timer should have been cancelled.
    act(() => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS + 100)
    })
    expect(mockReplace).toHaveBeenCalledTimes(1)
  })

  it('clears all filters and resets URL on Reset', () => {
    render(
      <ActivityLogClient
        initialData={sampleData}
        initialFilters={{
          search: 'corr-1',
          classification: 'MUTATION',
          outcome: 'SUCCESS',
          startDate: '2026-12-01',
          endDate: '2026-12-08',
        }}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: /reset/i }))

    expect(mockReplace).toHaveBeenCalledWith('/admin/activity', { scroll: false })
    expect(screen.getByLabelText(/search activity log/i)).toHaveValue('')
  })

  it('pushes page URLs on pagination while preserving active filters', () => {
    render(
      <ActivityLogClient
        initialData={sampleData}
        initialFilters={{
          search: 'ops',
          classification: 'MUTATION',
          outcome: 'ALL',
          startDate: '',
          endDate: '',
        }}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: /next/i }))
    expect(mockPush).toHaveBeenCalledWith('/admin/activity?q=ops&type=MUTATION&page=2', {
      scroll: false,
    })
  })

  it('builds clean query strings via buildActivityLogHref', () => {
    expect(
      buildActivityLogHref(
        '/admin/activity',
        { search: '  ', classification: 'ALL', outcome: 'ALL', startDate: '', endDate: '' },
        1,
      ),
    ).toBe('/admin/activity')

    expect(
      buildActivityLogHref(
        '/admin/activity',
        {
          search: 'abc',
          classification: 'AUTH',
          outcome: 'FAILURE',
          startDate: '2026-12-01',
          endDate: '2026-12-08',
        },
        3,
      ),
    ).toBe('/admin/activity?q=abc&type=AUTH&outcome=FAILURE&from=2026-12-01&to=2026-12-08&page=3')
  })

  it('keeps what the user typed after a search request when that search comes back from the server', () => {
    const { rerender } = render(
      <ActivityLogClient initialData={sampleData} initialFilters={{ search: '' }} />,
    )
    const input = screen.getByLabelText(/^Search activity log/) as HTMLInputElement

    fireEvent.change(input, { target: { value: 'pay' } })
    act(() => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS)
    })
    expect(mockReplace).toHaveBeenLastCalledWith('/admin/activity?q=pay', { scroll: false })

    // The user keeps typing while the request for "pay" is in flight…
    fireEvent.change(input, { target: { value: 'payment' } })
    // …then the server answers for "pay".
    rerender(<ActivityLogClient initialData={sampleData} initialFilters={{ search: 'pay' }} />)
    expect(input.value).toBe('payment')

    act(() => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS)
    })
    expect(mockReplace).toHaveBeenLastCalledWith('/admin/activity?q=payment', { scroll: false })
  })

  it('takes the search from the URL when it changes from outside (back button)', () => {
    const { rerender } = render(
      <ActivityLogClient initialData={sampleData} initialFilters={{ search: 'pay' }} />,
    )
    const input = screen.getByLabelText(/^Search activity log/) as HTMLInputElement
    rerender(<ActivityLogClient initialData={sampleData} initialFilters={{ search: 'loan' }} />)
    expect(input.value).toBe('loan')
  })
})
