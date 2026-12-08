import { auth } from '@/auth'
import { redirect } from 'next/navigation'
import { getAdminAuditEventsQuery } from '@/models/admin/query'
import {
  ActivityLogClient,
  type ActivityLogData,
  type ActivityLogFilters,
} from '@/components/admin/ActivityLogClient'
import { parseAuditClassificationFilter } from '@/lib/domain/audit-classification'

export const metadata = {
  title: 'Activity & Audit Log | Crystal Kairos',
}

const ALLOWED_OUTCOMES = new Set(['SUCCESS', 'FAILURE', 'DENIED', 'BLOCKED'])
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/

interface PageProps {
  searchParams: Promise<{
    q?: string
    search?: string
    type?: string
    outcome?: string
    from?: string
    to?: string
    page?: string
  }>
}

const AdminActivityLogPage = async ({ searchParams }: PageProps) => {
  const session = await auth()
  if (!session) {
    redirect('/login')
  }
  if (session.user.role !== 'ADMIN' && session.user.role !== 'OWNER') {
    redirect('/unauthorized')
  }

  const sp = await searchParams
  const search = (sp.q ?? sp.search ?? '').trim()
  const classification = parseAuditClassificationFilter(sp.type)
  const outcome = sp.outcome && ALLOWED_OUTCOMES.has(sp.outcome) ? sp.outcome : 'ALL'
  const startDate = sp.from && DATE_ONLY_PATTERN.test(sp.from) ? sp.from : ''
  const endDate = sp.to && DATE_ONLY_PATTERN.test(sp.to) ? sp.to : ''
  const parsedPage = Number.parseInt(sp.page ?? '1', 10)
  const page = Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage : 1

  const result = await getAdminAuditEventsQuery({
    page,
    pageSize: 20,
    search: search || undefined,
    classification: classification === 'ALL' ? undefined : classification,
    outcome: outcome === 'ALL' ? undefined : outcome,
    startDate: startDate || undefined,
    endDate: endDate || undefined,
  })

  const initialData: ActivityLogData =
    result.success && result.data
      ? {
          events: result.data.events,
          total: result.data.total,
          page: result.data.page,
          pageSize: result.data.pageSize,
          totalPages: result.data.totalPages,
        }
      : {
          events: [],
          total: 0,
          page: 1,
          pageSize: 20,
          totalPages: 0,
        }

  const initialFilters: ActivityLogFilters = {
    search,
    classification,
    outcome,
    startDate,
    endDate,
  }

  return (
    <div className="p-4 sm:p-6 w-full max-w-7xl mx-auto">
      <ActivityLogClient initialData={initialData} initialFilters={initialFilters} />
    </div>
  )
}

export default AdminActivityLogPage
