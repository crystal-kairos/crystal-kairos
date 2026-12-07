import { AdminDashboardClient } from '@/components/admin/AdminDashboardClient'
import { getAdminDashboardStats } from '@/models/admin/query'
import { getLastMonthMembersCount } from '@/models/members/query'
import { AlertCircle } from 'lucide-react'
import { getUnmatchedDepositAlert } from '@/models/reconciliation/query'
import { UnmatchedDepositsAlert } from '@/components/admin/reconciliation/UnmatchedDepositsAlert'
import { getPendingBankPostingAlert } from '@/models/reconciliation/bank-postings'
import { PendingBankPostingsAlert } from '@/components/admin/reconciliation/PendingBankPostingsAlert'
import { getSchedulerAlert } from '@/models/admin/scheduler'
import { SchedulerAlert } from '@/components/admin/SchedulerAlert'

export const dynamic = 'force-dynamic'

const AdminDashboardPage = async () => {
  const [statsRes, lastMonthMembersRes, depositAlertRes, bankPostingAlertRes, schedulerAlertRes] = await Promise.all([
    getAdminDashboardStats(),
    getLastMonthMembersCount(),
    getUnmatchedDepositAlert(), // P3-10: only for staff with RECONCILIATION_MANAGE
    getPendingBankPostingAlert(), // P3-10B: only for the OWNER
    getSchedulerAlert(), // P4-04: only for the OWNER
  ])

  if (!statsRes.success || !statsRes.data) {
    return (
      <div className="bg-error-container/10 border border-error-container/30 text-error p-4 rounded-lg flex items-start gap-2 text-xs">
        <AlertCircle className="w-4.5 h-4.5 shrink-0 mt-0.5" />
        <span>Failed to load admin dashboard: {statsRes.error}</span>
      </div>
    )
  }

  const stats = statsRes.data
  const lastMonthCount = lastMonthMembersRes.success && lastMonthMembersRes.data ? lastMonthMembersRes.data : 0
  const membersChange = stats.activeMembersCount - lastMonthCount

  return (
    <>
      <SchedulerAlert alert={schedulerAlertRes.success ? schedulerAlertRes.data : null} />
      <UnmatchedDepositsAlert alert={depositAlertRes.success ? depositAlertRes.data : null} />
      <PendingBankPostingsAlert alert={bankPostingAlertRes.success ? bankPostingAlertRes.data : null} />
      <AdminDashboardClient
        stats={stats}
        membersChange={membersChange >= 0 ? membersChange : 0}
      />
    </>
  )
}

export default AdminDashboardPage
