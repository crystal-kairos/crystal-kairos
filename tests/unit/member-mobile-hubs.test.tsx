import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

const mockRouterRefresh = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: mockRouterRefresh,
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
  }),
}))

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

const mockUploadReceipt = vi.fn()
const mockSubmitEAjo = vi.fn()
vi.mock('@/models/eajo/actions', () => ({
  uploadReceiptAction: (...args: unknown[]) => mockUploadReceipt(...args),
  submitEAjoContributionAction: (...args: unknown[]) => mockSubmitEAjo(...args),
  payEAjoFromWalletAction: vi.fn(),
}))

vi.mock('@/models/loans/actions', () => ({
  decideGuarantorRequestAction: vi.fn(),
  withdrawGuarantorConsentAction: vi.fn(),
}))

vi.mock('@/models/wallet/actions', () => ({
  requestWalletWithdrawalAction: vi.fn(),
  cancelWalletWithdrawalAction: vi.fn(),
}))

vi.mock('@/components/auth/StepUpDialog', () => ({
  useStepUp: () => ({
    withStepUp: async (fn: () => Promise<unknown>) => fn(),
    stepUpDialog: null,
  }),
}))

import { MemberDashboardBento } from '@/components/members/MemberDashboardBento'
import { SavingsHubClient } from '@/components/savings/SavingsHubClient'
import { LoansHubClient } from '@/components/loans/LoansHubClient'
import { MemberWalletClient, type MemberWalletData } from '@/components/wallet/MemberWalletClient'
import { UploadAjoReceiptDialog } from '@/components/eajo/UploadAjoReceiptDialog'

describe('Member mobile polish: dashboard, hubs, wallet (UF-11)', () => {
  const writeText = vi.fn(async () => {})

  beforeEach(() => {
    writeText.mockClear()
    mockRouterRefresh.mockClear()
    mockUploadReceipt.mockReset()
    mockSubmitEAjo.mockReset()
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
  })

  afterEach(() => {
    cleanup()
  })

  const societyAccount = {
    bankName: 'Access Bank',
    accountNumber: '0099887766',
    accountName: 'Crystal Kairos Cooperative Society',
  }

  it('places the Welcome back greeting before the collapsible receiving account card', () => {
    render(
      <MemberDashboardBento
        userId='mem-1'
        memberName='Ada Member'
        membershipNumber='CK-000042'
        legacyMembershipNumber='OLD-19-004'
        showLegacyMembershipNumber={true}
        societyAccount={societyAccount}
        walletBalance={80000}
        ajoRecords={[]}
        hasBankAccounts={true}
        hasNextOfKin={true}
      />,
    )

    const heading = screen.getByRole('heading', { name: 'Welcome back, Ada Member' })
    const receivingLabel = screen.getByText(/Cooperative receiving account/i)
    // DOCUMENT_POSITION_FOLLOWING (4) means receivingLabel appears after heading in DOM order.
    expect(heading.compareDocumentPosition(receivingLabel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    // Collapsed by default: account details / narration are hidden until expanded.
    const toggle = screen.getByRole('button', { name: /Details/i })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText(/Copy narration/i)).toBeNull()

    // Expand reveals account name, membership number, narration, and How to Pay.
    fireEvent.click(toggle)
    expect(screen.getByRole('button', { name: /Hide/i }).getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('Crystal Kairos Cooperative Society')).toBeInTheDocument()
    expect(screen.getByText('CK-000042 SAV')).toBeInTheDocument()

    // Copying narration copies the canonical new number, never the old number.
    fireEvent.click(screen.getByRole('button', { name: /Copy narration/i }))
    expect(writeText).toHaveBeenCalledWith('CK-000042 SAV')
  })

  it('respects showLegacyMembershipNumber on both dashboard header and receiving account card', () => {
    const { rerender } = render(
      <MemberDashboardBento
        userId='mem-1'
        memberName='Ada Member'
        membershipNumber='CK-000042'
        legacyMembershipNumber='OLD-19-004'
        showLegacyMembershipNumber={true}
        societyAccount={societyAccount}
        walletBalance={50000}
        ajoRecords={[]}
        hasBankAccounts={true}
        hasNextOfKin={true}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: /Details/i }))
    // Both header and receiving-account card show the old number struck through.
    expect(screen.getAllByText('OLD-19-004')).toHaveLength(2)
    expect(screen.getAllByText('(old)')).toHaveLength(2)

    rerender(
      <MemberDashboardBento
        userId='mem-1'
        memberName='Ada Member'
        membershipNumber='CK-000042'
        legacyMembershipNumber='OLD-19-004'
        showLegacyMembershipNumber={false}
        societyAccount={societyAccount}
        walletBalance={50000}
        ajoRecords={[]}
        hasBankAccounts={true}
        hasNextOfKin={true}
      />,
    )

    expect(screen.getAllByText('CK-000042').length).toBeGreaterThanOrEqual(2)
    expect(screen.queryByText('OLD-19-004')).toBeNull()
    expect(screen.queryByText('(old)')).toBeNull()
  })

  it('replaces unclear Save/Update Details wallet buttons with Manage wallet and renders mobile activity list without wrapping amounts', () => {
    render(
      <MemberDashboardBento
        userId='mem-1'
        memberName='Ada Member'
        membershipNumber='CK-000042'
        showLegacyMembershipNumber={false}
        walletBalance={80000}
        ajoRecords={[]}
        recentReceipts={[
          {
            id: 'rec-1',
            submissionNumber: 'SUB-000007',
            categoryLabel: 'Wallet Top-Up',
            claimedAmount: 80000,
            status: 'CONFIRMED',
            submittedAt: '2026-12-09T10:00:00.000Z',
            rejectionReason: null,
          },
        ]}
        hasBankAccounts={true}
        hasNextOfKin={true}
      />,
    )

    const walletLink = screen.getByRole('link', { name: /Manage wallet/i })
    expect(walletLink.getAttribute('href')).toBe('/dashboard/mem-1/wallet')
    expect(screen.queryByRole('link', { name: /^Save$/i })).toBeNull()
    expect(screen.queryByRole('link', { name: /Update Details/i })).toBeNull()

    const mobileList = screen.getByTestId('recent-activity-mobile-list')
    const amountEl = within(mobileList).getByText(/\+₦80,000\.00/)
    expect(amountEl.className).toContain('whitespace-nowrap')
    expect(within(mobileList).getByText('Wallet Top-Up')).toBeInTheDocument()
    expect(within(mobileList).getByText('Confirmed')).toBeInTheDocument()
  })

  it('uses compact 2-column stat grids (total wide) and drops Back to Dashboard on Savings, Loans, and Wallet hubs', () => {
    const { unmount: unmountSavings } = render(
      <SavingsHubClient userId='mem-1' savingsPlans={[]} availableProducts={[]} />,
    )
    expect(screen.getByRole('heading', { name: 'Savings Hub' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Back to Dashboard/i })).toBeNull()
    const savingsGrid = screen.getByTestId('savings-stats-grid')
    expect(savingsGrid.className).toContain('grid-cols-2')
    expect(savingsGrid.firstElementChild?.className).toContain('col-span-2')
    unmountSavings()

    const { unmount: unmountLoans } = render(
      <LoansHubClient userId='mem-1' loans={[]} totalSavings={50000} />,
    )
    expect(screen.getByRole('heading', { name: 'Borrowing Hub' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Back to Dashboard/i })).toBeNull()
    const loansGrid = screen.getByTestId('loans-stats-grid')
    expect(loansGrid.className).toContain('grid-cols-2')
    expect(loansGrid.firstElementChild?.className).toContain('col-span-2')
    unmountLoans()

    const walletData: MemberWalletData = {
      totalBalance: 80000,
      heldBalance: 10000,
      availableBalance: 70000,
      minimum: 1000,
      overdueCount: 0,
      overdueTotal: 0,
      settlementOpen: false,
      accounts: [
        {
          id: 'acct-1',
          bankName: 'GTBank',
          accountName: 'Ada Member',
          accountNumberMasked: '******7890',
          isPrimary: true,
        },
      ],
      history: { total: 0, page: 1, pageSize: 10, rows: [] },
    }
    render(<MemberWalletClient userId='mem-1' data={walletData} canAct={true} />)
    const walletGrid = screen.getByTestId('wallet-stats-grid')
    expect(walletGrid.className).toContain('grid-cols-2')
    expect(walletGrid.firstElementChild?.className).toContain('col-span-2')
    expect(within(walletGrid).getByText('Wallet balance')).toBeInTheDocument()
  })

  it('keeps UploadAjoReceiptDialog within 90dvh and preserves optimistic start/revert on upload error', async () => {
    let resolveUpload: ((v: { success: boolean; error?: string }) => void) | null = null
    mockUploadReceipt.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveUpload = resolve
        }),
    )

    const onOptimisticStart = vi.fn()
    const onOptimisticRevert = vi.fn()

    render(
      <UploadAjoReceiptDialog
        open={true}
        onOpenChange={() => {}}
        userId='mem-1'
        eAjoMemberId='ajo-1'
        groupTitle='Monthly Thrift'
        today='2026-12-09'
        periods={[
          {
            id: 'p-1',
            periodNumber: 1,
            dueDate: '2026-12-10',
            totalOutstanding: 10000,
            penaltyOutstanding: 0,
            inReview: false,
          },
        ]}
        onOptimisticStart={onOptimisticStart}
        onOptimisticRevert={onOptimisticRevert}
      />,
    )

    const dialog = screen.getByRole('dialog', { name: 'Upload contribution receipt' })
    expect(dialog.className).toContain('max-h-[90dvh]')

    const fileInput = dialog.querySelector('#ajo-file') as HTMLInputElement
    const file = new File(['receipt'], 'receipt.png', { type: 'image/png' })
    fireEvent.change(fileInput, { target: { files: [file] } })

    fireEvent.click(within(dialog).getByRole('button', { name: 'Submit receipt' }))
    expect(onOptimisticStart).toHaveBeenCalledWith(['p-1'])

    await act(async () => {
      resolveUpload?.({ success: false, error: 'Receipt upload rejected.' })
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(onOptimisticRevert).toHaveBeenCalledWith(['p-1'])
    })
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Receipt upload rejected.')
  })
})
