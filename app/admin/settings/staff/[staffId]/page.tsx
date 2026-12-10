import Link from 'next/link'
import { AlertCircle, ArrowLeft } from 'lucide-react'
import { AccountSecurityPanel } from '@/components/admin/AccountSecurityPanel'
import { formatDateTime } from '@/lib/domain/format-date'
import { getStaffAccountForOwnerAction } from '@/models/auth/accountSecurityActions'

export const dynamic = 'force-dynamic'

/** OQ-42 / F-01: owner-only account-security page for one staff account. */
const StaffAccountPage = async ({ params }: { params: Promise<{ staffId: string }> }) => {
  const { staffId } = await params
  const res = await getStaffAccountForOwnerAction(staffId)

  if (!res.success) {
    return (
      <div className='flex flex-col gap-4'>
        <BackLink />
        <div className='bg-error-container/10 border border-error-container/30 text-error p-4 rounded-lg flex items-start gap-2 text-xs'>
          <AlertCircle className='w-4 h-4 shrink-0 mt-0.5' aria-hidden />
          <span>{res.error || 'Only the owner can manage staff accounts.'}</span>
        </div>
      </div>
    )
  }

  const { staff, status, isSelf } = res.data

  return (
    <div className='flex flex-col gap-6 w-full py-2'>
      <BackLink />
      <div>
        <h1 className='text-2xl font-bold font-heading text-primary leading-tight'>{staff.name}</h1>
        <p className='text-xs text-muted-foreground mt-1'>
          {staff.role === 'OWNER' ? 'Owner' : 'Admin'} · {staff.email} · added {formatDateTime(staff.createdAt)}
          {staff.role === 'ADMIN' ? ` · ${staff.permissionCount} permission${staff.permissionCount === 1 ? '' : 's'}` : ''}
        </p>
      </div>
      {isSelf ? (
        <p className='text-sm text-muted-foreground'>
          This is your own account. Manage your sessions, devices and two-step verification on your{' '}
          <Link href='/security' className='font-bold text-primary underline'>
            Security page
          </Link>
          .
        </p>
      ) : status ? (
        <AccountSecurityPanel userId={staff.id} userName={staff.name} status={status} />
      ) : null}
    </div>
  )
}

function BackLink() {
  return (
    <Link href='/admin/settings' className='inline-flex items-center gap-1 text-xs font-bold text-primary underline'>
      <ArrowLeft className='h-3.5 w-3.5' aria-hidden />
      Back to settings
    </Link>
  )
}

export default StaffAccountPage
