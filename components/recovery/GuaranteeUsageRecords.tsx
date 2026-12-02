import { Handshake } from 'lucide-react'
import type { GuaranteeUsageRecord } from '@/models/recovery/query'

function naira(v: string) {
  return `₦${Number(v).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

/** Statement shown with every record of guarantor savings used to pay a member's debt (OQ-22). */
export const GUARANTEE_USAGE_NOTICE =
  'This record is kept for reference and in case of a dispute. Crystal Kairos does not collect this amount ' +
  'for the guarantor or take part in settling it: the member and the guarantor settle it between themselves, outside the app.'

/**
 * Records of a guarantor's savings used to recover a member's overdue debt (owner decision OQ-22).
 * Shown to the guarantor (Guarantees page) and to the borrower (loan and e-ajo pages).
 */
export function GuaranteeUsageRecords({ records, role }: { records: GuaranteeUsageRecord[]; role: 'GUARANTOR' | 'BORROWER' }) {
  const rows = records.filter((r) => r.role === role)
  if (rows.length === 0) return null
  return (
    <div className="mb-4 rounded-lg border border-border bg-muted/30 p-3 text-sm space-y-2">
      <div className="flex items-center gap-2 font-bold text-primary">
        <Handshake className="w-4 h-4" />
        {role === 'GUARANTOR' ? 'Your savings used as a guarantor' : "Your guarantor's savings used for your debt"}
      </div>
      <ul className="space-y-1">
        {rows.map((r) => (
          <li key={r.id}>
            {r.usedOn}: {naira(r.amount)} of {r.guarantorName}&apos;s savings paid {r.borrowerName}&apos;s overdue {r.label.toLowerCase()}
            {r.reversed ? ' (later reversed)' : ''}.
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">{GUARANTEE_USAGE_NOTICE}</p>
    </div>
  )
}
