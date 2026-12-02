import { AlertTriangle } from 'lucide-react'
import type { MemberRecoveryNotice } from '@/models/recovery/query'

function naira(v: string) {
  return `₦${Number(v).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

/**
 * Final-notice display for members (P3-06B, §2.4 step 2): the amount due, the deadline and, for
 * guarantors, that their reserved savings may be used. Server component; no actions.
 */
export function RecoveryNoticeBanner({ notices }: { notices: MemberRecoveryNotice[] }) {
  if (notices.length === 0) return null
  return (
    <div className="space-y-2 mb-4">
      {notices.map((n) => (
        <div
          key={n.id}
          role="alert"
          className="flex gap-3 items-start rounded-lg border border-error-container/50 bg-error-container/10 p-3 text-sm"
        >
          <AlertTriangle className="w-5 h-5 shrink-0 text-error mt-0.5" />
          <div className="space-y-0.5">
            <div className="font-bold text-primary">
              {n.role === 'BORROWER' ? 'Final notice: ' : 'Final notice to a member you guarantee: '}
              {n.label} (due {n.dueDate})
            </div>
            <div>
              {n.role === 'BORROWER'
                ? `${naira(n.outstanding)} is overdue. `
                : `${naira(n.outstanding)} is overdue on an obligation you guarantee. `}
              {n.status === 'NOTICE_ISSUED' && n.noticeDeadline
                ? `Please make sure it is paid by ${n.noticeDeadline}. `
                : n.noticeDeadline
                  ? `The deadline (${n.noticeDeadline}) has passed. `
                  : ''}
              {n.role === 'BORROWER'
                ? 'After the deadline the cooperative may recover it from your wallet and savings, and then from your guarantor, after staff approval.'
                : 'If the member does not pay, part of your reserved savings may be used to recover it, after a separate staff approval.'}
            </div>
            {Number(n.totalRecovered) > 0 && (
              <div className="text-xs text-muted-foreground">Already recovered: {naira(n.totalRecovered)}</div>
            )}
          </div>
        </div>
      ))}
    </div>
  )
}
