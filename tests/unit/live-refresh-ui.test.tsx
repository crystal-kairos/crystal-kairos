import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const mockRouterRefresh = vi.fn()
const mockRouterPush = vi.fn()
let mockPathname = '/admin/verification'

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: mockRouterRefresh,
    push: mockRouterPush,
    replace: vi.fn(),
    prefetch: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
  }),
  usePathname: () => mockPathname,
  useSearchParams: () => new URLSearchParams(),
}))

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

const mockGetUnreadCount = vi.fn()
const mockMarkNotificationRead = vi.fn()
const mockMarkAllNotificationsRead = vi.fn()

vi.mock('@/models/notifications/actions', () => ({
  getMyUnreadNotificationCountAction: (...args: unknown[]) => mockGetUnreadCount(...args),
  markNotificationReadAction: (...args: unknown[]) => mockMarkNotificationRead(...args),
  markAllNotificationsReadAction: (...args: unknown[]) => mockMarkAllNotificationsRead(...args),
}))

const mockConfirmReceipt = vi.fn()
const mockRejectReceipt = vi.fn()
const mockCorrectValueDate = vi.fn()

vi.mock('@/models/admin/paymentReviewActions', () => ({
  confirmReceiptAction: (...args: unknown[]) => mockConfirmReceipt(...args),
  rejectReceiptAction: (...args: unknown[]) => mockRejectReceipt(...args),
  correctPaymentValueDateAction: (...args: unknown[]) => mockCorrectValueDate(...args),
}))

const mockUploadReceipt = vi.fn()
vi.mock('@/models/eajo/actions', () => ({
  uploadReceiptAction: (...args: unknown[]) => mockUploadReceipt(...args),
}))

const mockSubmitLoanRepayment = vi.fn()
const mockSubmitLoanFee = vi.fn()
vi.mock('@/models/loans/actions', () => ({
  acceptLoanOfferAction: vi.fn(),
  cancelLoanApplicationAction: vi.fn(),
  declineLoanOfferAction: vi.fn(),
  payLoanFeeFromWalletAction: vi.fn(),
  payLoanFromWalletAction: vi.fn(),
  submitLoanFeeReceiptAction: (...args: unknown[]) => mockSubmitLoanFee(...args),
  submitLoanRepaymentAction: (...args: unknown[]) => mockSubmitLoanRepayment(...args),
}))

import { LiveRefreshController } from '@/components/layout/LiveRefreshController'
import { NotificationList } from '@/components/notifications/NotificationList'
import { PaymentReviewQueueClient } from '@/components/admin/payments/PaymentReviewQueueClient'
import { LoanDetailsClient } from '@/components/loans/LoanDetailsClient'
import type { InAppNotificationItem } from '@/features/notification/channels/in-app.channel'
import type { ReviewQueueItem } from '@/lib/services/payment-review.service'

function makeQueueItem(overrides: Partial<ReviewQueueItem> = {}): ReviewQueueItem {
  return {
    id: 'sub-1',
    submissionNumber: 'SUB-2026-0001',
    purpose: 'SAVINGS_DEPOSIT',
    member: { id: 'mem-1', name: 'Ada Member', email: 'ada@example.test', membershipNumber: 'CK-001' },
    claimedAmount: 25000,
    paidOn: '2026-12-01',
    submittedAt: '2026-12-01T10:00:00.000Z',
    ageHours: 2,
    slaBreached: false,
    bankReference: 'TRF-100',
    payerAccountName: 'Ada Member',
    narration: null,
    receivingAccount: null,
    receiptUrl: '/api/files/file-1',
    targets: [
      {
        targetType: 'SAVINGS',
        targetId: 'sav-1',
        requestedAmount: 25000,
        productLabel: 'Regular Savings',
        periodLabel: 'Month 1',
        adminHref: null,
      },
    ],
    duplicates: [],
    priorRejections: [],
    shieldNote: null,
    ...overrides,
  }
}

describe('LiveRefreshController UI (P4-06)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mockRouterRefresh.mockReset()
    mockGetUnreadCount.mockReset()
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('polls router.refresh() on live admin queue routes and displays near-live control', () => {
    mockPathname = '/admin/verification'
    render(
      <LiveRefreshController
        notificationsHref='/admin/notifications'
        unreadCount={2}
        scope='admin'
      />,
    )

    expect(screen.getByText('Near-live')).toBeInTheDocument()
    expect(screen.getByLabelText('Notifications, 2 unread')).toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(15_000)
    })
    expect(mockRouterRefresh).toHaveBeenCalledTimes(1)
    expect(mockGetUnreadCount).not.toHaveBeenCalled()
  })

  it('polls only unread badge count (not router.refresh) on excluded form/settings routes', async () => {
    mockPathname = '/admin/settings'
    mockGetUnreadCount.mockResolvedValue({ success: true, data: { unreadCount: 5 } })

    render(
      <LiveRefreshController
        notificationsHref='/admin/notifications'
        unreadCount={1}
        scope='admin'
      />,
    )

    expect(screen.queryByText('Near-live')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Notifications, 1 unread')).toBeInTheDocument()

    await act(async () => {
      vi.advanceTimersByTime(30_000)
      await Promise.resolve()
    })

    expect(mockRouterRefresh).not.toHaveBeenCalled()
    expect(mockGetUnreadCount).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText('Notifications, 5 unread')).toBeInTheDocument()
  })

  it('does not poll on unauthenticated routes or mismatched scope', () => {
    mockPathname = '/login'
    render(
      <LiveRefreshController
        notificationsHref='/admin/notifications'
        unreadCount={0}
        scope='admin'
      />,
    )

    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(mockRouterRefresh).not.toHaveBeenCalled()
    expect(mockGetUnreadCount).not.toHaveBeenCalled()
  })
})

describe('Optimistic updates and error rollback (P4-06)', () => {
  beforeEach(() => {
    mockRouterRefresh.mockReset()
    mockRouterPush.mockReset()
    mockConfirmReceipt.mockReset()
    mockRejectReceipt.mockReset()
    mockMarkNotificationRead.mockReset()
    mockMarkAllNotificationsRead.mockReset()
    mockUploadReceipt.mockReset()
    mockSubmitLoanRepayment.mockReset()
    mockPathname = '/admin/verification'
  })

  afterEach(() => {
    cleanup()
  })

  it('keeps the review dialog open until the server answers, shows a refusal there, and hides the receipt once confirmed', async () => {
    let resolveConfirm: ((value: { success: boolean; error?: string }) => void) | null = null
    mockConfirmReceipt.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveConfirm = resolve
        }),
    )

    const item = makeQueueItem()
    const { rerender } = render(
      <PaymentReviewQueueClient
        tab='queue'
        isOwner={true}
        confirmed={null}
        queue={{
          items: [item],
          page: 1,
          totalPages: 1,
          total: 1,
          slaHours: 48,
          overdueCount: 0,
          totalWaiting: 1,
          countsByProduct: { SAVINGS: 1 },
          reviewableProducts: ['SAVINGS'],
        }}
      />,
    )

    expect(screen.getByRole('button', { name: /Waiting \(1\)/ })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Review' }))
    fireEvent.click(screen.getByRole('button', { name: /Confirm ₦/i }))

    // While the server works: dialog still open, button disabled, receipt still counted.
    await waitFor(() => expect(screen.getByRole('button', { name: /Confirm ₦/i })).toBeDisabled())
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    // (the modal hides the page behind it from the accessibility tree)
    expect(screen.getByRole('button', { name: /Waiting \(1\)/, hidden: true })).toBeInTheDocument()

    // Server refuses -> the error is shown inside the still-open dialog.
    await act(async () => {
      resolveConfirm?.({ success: false, error: 'Already reviewed by another administrator.' })
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toHaveTextContent('Already reviewed by another administrator.')
    })
    expect(screen.getByRole('button', { name: /Confirm ₦/i })).not.toBeDisabled()
    expect(mockRouterRefresh).not.toHaveBeenCalled()

    // Retry succeeds -> dialog closes, receipt hidden at once, page refreshed.
    mockConfirmReceipt.mockResolvedValueOnce({ success: true })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Confirm ₦/i }))
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.queryByText('SUB-2026-0001')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Waiting \(0\)/ })).toBeInTheDocument()
    expect(mockRouterRefresh).toHaveBeenCalled()

    // The refreshed server snapshot no longer lists it; a new receipt appears without reload.
    const newItem = makeQueueItem({ id: 'sub-2', submissionNumber: 'SUB-2026-0002' })
    rerender(
      <PaymentReviewQueueClient
        tab='queue'
        isOwner={true}
        confirmed={null}
        queue={{
          items: [newItem],
          page: 1,
          totalPages: 1,
          total: 1,
          slaHours: 48,
          overdueCount: 0,
          totalWaiting: 1,
          countsByProduct: { SAVINGS: 1 },
          reviewableProducts: ['SAVINGS'],
        }}
      />,
    )
    expect(screen.getByText('SUB-2026-0002')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Waiting \(1\)/ })).toBeInTheDocument()
  })

  it('optimistically marks notifications read and reverts with an alert when the server action fails', async () => {
    let resolveMark: ((value: { success: boolean; error?: string }) => void) | null = null
    mockMarkNotificationRead.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveMark = resolve
        }),
    )

    const items: InAppNotificationItem[] = [
      {
        id: 'notif-1',
        event: 'PAYMENT_CONFIRMED',
        label: 'Payment confirmed',
        title: 'Receipt confirmed',
        message: 'Your savings deposit was confirmed.',
        linkPath: null,
        createdAt: '2026-12-01T10:00:00.000Z',
        readAt: null,
      },
    ]

    render(
      <NotificationList
        items={items}
        unread={1}
        page={1}
        totalPages={1}
        unreadOnly={false}
        basePath='/dashboard/mem-1/notifications'
      />,
    )

    expect(screen.getByText('Unread (1)')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Mark as read' })).toBeInTheDocument()

    // Click Mark as read -> immediately updates optimistically
    fireEvent.click(screen.getByRole('button', { name: 'Mark as read' }))
    expect(screen.getByText('Unread (0)')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Mark as read' })).not.toBeInTheDocument()

    // Server fails -> reverts read status and unread count, and displays alert
    await act(async () => {
      resolveMark?.({ success: false, error: 'Database unavailable.' })
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(screen.getByText('Unread (1)')).toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: 'Mark as read' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Database unavailable.')
  })

  it('shows notifications that arrive by live refresh after "mark all as read" as unread', async () => {
    mockMarkAllNotificationsRead.mockResolvedValue({ success: true })
    const base: InAppNotificationItem = {
      id: 'notif-1',
      event: 'PAYMENT_CONFIRMED',
      label: 'Payment confirmed',
      title: 'Receipt confirmed',
      message: 'Your savings deposit was confirmed.',
      linkPath: null,
      createdAt: '2026-12-01T10:00:00.000Z',
      readAt: null,
    }
    const props = { page: 1, totalPages: 1, unreadOnly: false, basePath: '/dashboard/mem-1/notifications' }
    const { rerender } = render(<NotificationList {...props} items={[base]} unread={1} />)

    fireEvent.click(screen.getByRole('button', { name: /Mark all as read/ }))
    expect(screen.getByText('Unread (0)')).toBeInTheDocument()
    await waitFor(() => expect(mockRouterRefresh).toHaveBeenCalled())

    // Server snapshot after the action: the first one is read, a new one arrived meanwhile.
    const fresh: InAppNotificationItem = { ...base, id: 'notif-2', title: 'Loan offer ready', readAt: null }
    rerender(
      <NotificationList
        {...props}
        items={[fresh, { ...base, readAt: '2026-12-01T10:05:00.000Z' }]}
        unread={1}
      />,
    )

    expect(screen.getByText('Unread (1)')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Mark as read' })).toHaveLength(1)
  })

  it('optimistically shows a submitted loan receipt and reverts on upload/submission error, and reflects admin confirmation on refresh', async () => {
    let resolveUpload: ((value: { success: boolean; fileId?: string; error?: string }) => void) | null = null
    mockUploadReceipt.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveUpload = resolve
        }),
    )

    const baseLoan = {
      id: 'loan-1',
      userId: 'mem-1',
      status: 'ACTIVE',
      purpose: 'Equipment',
      requestedAmount: 100000,
      approvedAmount: 100000,
      duration: 6,
      requestedDurationMonths: 6,
      monthlyInterestRatePercent: 2,
      applicationFee: 1000,
      outstandingBalance: 100000,
      totalRepaid: 0,
      rejectionReason: null,
      createdAt: new Date('2026-11-01T00:00:00Z'),
      disbursedAt: new Date('2026-11-05T00:00:00Z'),
      offer: null,
      offerQuote: null,
      settlementQuote: { total: 100000, principal: 100000, interest: 0, penalty: 0 },
      guarantee: null,
      feeOutstanding: 0,
      instalments: [
        {
          id: 'inst-1',
          instalmentNumber: 1,
          dueDate: new Date('2026-12-05T00:00:00Z'),
          principalDue: 20000,
          interestDue: 2000,
          principalPaid: 0,
          interestPaid: 0,
          principalWrittenOff: 0,
          interestWrittenOff: 0,
          penaltyAssessed: 0,
          penaltyPaid: 0,
          penaltyWaived: 0,
          status: 'PENDING',
        },
      ],
      pendingSubmissions: [] as {
        id: string
        submissionNumber: string
        claimedAmount: number
        paidOn: Date
        submittedAt: Date
        purpose: 'LOAN_REPAYMENT' | 'LOAN_APPLICATION_FEE' | null
      }[],
      payments: [] as {
        paymentId: string
        paymentNumber: string
        valueDate: Date
        source: string
        penalty: number
        interest: number
        principal: number
      }[],
      availableWallet: 0,
    }

    const { rerender } = render(
      <LoanDetailsClient
        userId='mem-1'
        loan={baseLoan as unknown as React.ComponentProps<typeof LoanDetailsClient>['loan']}
      />,
    )

    // Open payment dialog for next instalment
    fireEvent.click(screen.getByRole('button', { name: /Pay instalment/i }))

    // Attach a receipt file via the hidden file input
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    expect(fileInput).toBeTruthy()
    const file = new File(['receipt-bytes'], 'receipt.png', { type: 'image/png' })
    fireEvent.change(fileInput, { target: { files: [file] } })

    // Submit receipt -> optimistic "Payments under review" entry appears immediately
    fireEvent.click(screen.getByRole('button', { name: /Submit receipt/i }))
    expect(screen.getByText('Payments under review')).toBeInTheDocument()
    expect(screen.getByText(/Submitting…/)).toBeInTheDocument()

    // Upload fails -> optimistic entry is reverted and alert message is shown
    await act(async () => {
      resolveUpload?.({ success: false, error: 'Receipt image was rejected by storage.' })
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(screen.queryByText(/Submitting…/)).not.toBeInTheDocument()
    })
    expect(screen.queryByText('Payments under review')).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Receipt image was rejected by storage.')

    // When admin confirms a receipt and router.refresh() updates props, member state updates without reload
    rerender(
      <LoanDetailsClient
        userId='mem-1'
        loan={{
          ...baseLoan,
          totalRepaid: 22000,
          outstandingBalance: 78000,
          payments: [
            {
              paymentId: 'pay-1',
              paymentNumber: 'PAY-2026-0001',
              valueDate: new Date('2026-12-01T00:00:00Z'),
              source: 'RECEIPT',
              penalty: 0,
              interest: 2000,
              principal: 20000,
            },
          ],
        } as unknown as React.ComponentProps<typeof LoanDetailsClient>['loan']}
      />,
    )
    expect(screen.getByText(/PAY-2026-0001/)).toBeInTheDocument()
  })
})
