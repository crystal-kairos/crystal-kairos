import { AlertCircle } from 'lucide-react'
import { requirePermission } from '@/lib/authz/guards'
import { AdminPermission, UserRole } from '@/generated/prisma/enums'
import { searchReversalsAction } from '@/models/reversals/actions'
import { ReversalsClient } from '@/components/admin/payments/ReversalsClient'

export const dynamic = 'force-dynamic'

interface PageProps {
  searchParams: Promise<{ q?: string; page?: string }>
}

/** P3-09: reverse confirmed payments and paid payouts; capacity alerts and owner correction tasks. */
export default async function AdminReversalsPage({ searchParams }: PageProps) {
  const actor = await requirePermission(AdminPermission.PAYMENTS_REVERSE)
  const sp = await searchParams
  const res = await searchReversalsAction({ q: sp.q, page: Number(sp.page) || 1 })
  if (!res.success) {
    return (
      <div className='p-4 rounded-lg flex items-start gap-2 text-sm bg-error-container/10 text-error'>
        <AlertCircle className='w-4 h-4 shrink-0 mt-0.5' />
        <span>Reversals could not be loaded: {res.error}</span>
      </div>
    )
  }
  return (
    <div className='container mx-auto py-6 px-2'>
      <ReversalsClient data={res.data} isOwner={actor.role === UserRole.OWNER} initialQuery={sp.q ?? ''} />
    </div>
  )
}
