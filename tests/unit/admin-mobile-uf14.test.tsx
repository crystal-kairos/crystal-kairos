import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { HorizontalScrollStrip } from '@/components/ui/HorizontalScrollStrip'
import { ScrollableTable } from '@/components/ui/ScrollableTable'

const mockGetAllMembers = vi.fn()
const mockToastWarning = vi.fn()
const mockToastError = vi.fn()
const mockToastSuccess = vi.fn()

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
  }),
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      if (key === 'table.filters.download_selected') {
        return `Download Selected (${opts?.count ?? 0})`
      }
      if (key === 'table.filters.download_all') return 'Download CSV'
      if (key === 'table.filters.search.placeholder') return 'Search name, email, or ID'
      if (key === 'table.filters.search.label') return 'Search members by name, email, membership number or old membership number'
      return key
    },
  }),
}))

vi.mock('react-redux', () => ({
  useSelector: () => ({ sidebarIsCollapsed: false }),
}))

vi.mock('@/hooks/useMediaQuery', () => ({
  default: () => true,
  useMediaQuery: () => true,
}))

vi.mock('@/models/members/query', () => ({
  getAllMembers: (...args: unknown[]) => mockGetAllMembers(...args),
}))

vi.mock('sonner', () => ({
  toast: {
    warning: (...args: unknown[]) => mockToastWarning(...args),
    error: (...args: unknown[]) => mockToastError(...args),
    success: (...args: unknown[]) => mockToastSuccess(...args),
  },
}))

import MembersData from '@/components/admin/MembersData'

const sampleMembers = [
  {
    id: 'mem-1',
    name: 'Adaeze Obi',
    email: 'adaeze@example.test',
    createdAt: '2026-10-01T10:00:00.000Z',
    userInfo: { phoneNumber: '+2348010000001', gender: 'FEMALE' },
    membership: {
      membershipNumber: 'CK-000101',
      legacyMembershipNumber: 'OLD-101',
      status: 'APPROVED',
    },
  },
  {
    id: 'mem-2',
    name: 'Chuka Eze',
    email: 'chuka@example.test',
    createdAt: '2026-10-02T10:00:00.000Z',
    userInfo: { phoneNumber: '+2348010000002', gender: 'MALE' },
    membership: {
      membershipNumber: 'CK-000102',
      legacyMembershipNumber: null,
      status: 'PENDING',
    },
  },
]

describe('UF-14 admin mobile primitives & members follow-ups', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetAllMembers.mockResolvedValue({
      success: true,
      data: sampleMembers,
      meta: { total: 2, page: 1, pageSize: 10, totalPages: 2 },
    })
  })

  it('HorizontalScrollStrip scrolls the active tab into view on mount and activeKey change', () => {
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView

    const TabsDemo = ({ active }: { active: string }) => (
      <HorizontalScrollStrip activeKey={active} label="Settings sections">
        {['overview', 'staff', 'permissions', 'audit', 'society'].map((tab) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={active === tab}
          >
            {tab}
          </button>
        ))}
      </HorizontalScrollStrip>
    )

    const { rerender } = render(<TabsDemo active="overview" />)
    expect(scrollIntoView).toHaveBeenCalledTimes(1)

    rerender(<TabsDemo active="society" />)
    expect(scrollIntoView).toHaveBeenCalledTimes(2)
    expect(scrollIntoView).toHaveBeenLastCalledWith({
      behavior: 'smooth',
      block: 'nearest',
      inline: 'center',
    })
  })

  it('ScrollableTable shows horizontal swipe hint when table overflows viewport', () => {
    const { container } = render(
      <ScrollableTable>
        <table>
          <tbody>
            <tr>
              <td>Column 1</td>
              <td>Column 2</td>
            </tr>
          </tbody>
        </table>
      </ScrollableTable>,
    )

    const scroller = container.querySelector('.overflow-x-auto') as HTMLElement
    expect(scroller).not.toBeNull()

    Object.defineProperty(scroller, 'scrollWidth', { configurable: true, value: 900 })
    Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 360 })
    Object.defineProperty(scroller, 'scrollLeft', { configurable: true, value: 0 })

    fireEvent.scroll(scroller)
    expect(screen.getByText(/swipe for more/i)).toBeInTheDocument()

    // Scrolling all the way to the right edge hides the right-edge swipe hint.
    Object.defineProperty(scroller, 'scrollLeft', { configurable: true, value: 540 })
    fireEvent.scroll(scroller)
    expect(screen.queryByText(/swipe for more/i)).toBeNull()
  })

  it('MembersData keeps row selection across page changes and clears it when search changes', async () => {
    render(<MembersData canExportMembers />)

    await waitFor(() => {
      expect(screen.getAllByText('Adaeze Obi').length).toBeGreaterThan(0)
    })

    // Select the first member via checkbox (card or table row)
    const checkbox = screen.getByRole('checkbox', { name: /select adaeze obi/i })
    fireEvent.click(checkbox)

    expect(
      screen.getByRole('button', { name: 'Download Selected (1)' }),
    ).toBeInTheDocument()

    // Changing page keeps the selection intact within the same filter set
    const nextPageBtn = screen.getByTitle('table.pagination.next')
    fireEvent.click(nextPageBtn)
    expect(
      screen.getByRole('button', { name: 'Download Selected (1)' }),
    ).toBeInTheDocument()

    // Changing search clears selection so stale rows outside the filter cannot be exported
    const searchInput = screen.getByLabelText(/^Search members by name/)
    fireEvent.change(searchInput, { target: { value: 'Chuka' } })

    expect(
      screen.getByRole('button', { name: 'Download CSV' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /Download Selected/i }),
    ).toBeNull()
  })

  it('MembersData informs staff with a warning toast when CSV export is truncated at the row cap', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response('\uFEFFName\nAdaeze Obi\n', {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="members-2026-12-09.csv"',
          'X-Export-Row-Count': '50000',
          'X-Export-Truncated': 'true',
          'X-Export-Limit': '50000',
        },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const createObjectURL = vi.fn(() => 'blob:members-csv')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL,
      revokeObjectURL,
    })

    render(<MembersData canExportMembers />)

    await waitFor(() => {
      expect(screen.getAllByText('Adaeze Obi').length).toBeGreaterThan(0)
    })

    const downloadBtn = screen.getByRole('button', { name: 'Download CSV' })
    fireEvent.click(downloadBtn)

    await waitFor(() => {
      expect(mockToastWarning).toHaveBeenCalledWith(
        expect.stringContaining('50,000'),
      )
    })

    vi.unstubAllGlobals()
  })
})
