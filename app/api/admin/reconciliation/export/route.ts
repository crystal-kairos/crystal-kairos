import { NextRequest, NextResponse } from 'next/server'
import { AdminPermission } from '@/generated/prisma/enums'
import { prisma } from '@/lib/prisma'
import { AuthzError, requirePermission } from '@/lib/authz/guards'
import { formatDateOnly, lagosToday, parseDateOnly } from '@/lib/domain/dates'
import { AuditAction, AuditOutcome, recordAuditEvent } from '@/lib/services/audit.service'
import { buildReconciliationExportCsv } from '@/lib/services/reconciliation.service'

const NO_STORE = { 'Cache-Control': 'private, no-store, max-age=0', Pragma: 'no-cache' }
const DATE = /^\d{4}-\d{2}-\d{2}$/
const MAX_DAYS = 366

/**
 * P3-10 / §4.3: reconciliation export of every cash movement between `from` and `to` (Lagos
 * calendar days, default today). RECONCILIATION_MANAGE only; audited.
 */
export async function GET(request: NextRequest) {
  try {
    const actor = await requirePermission(AdminPermission.RECONCILIATION_MANAGE)
    const today = lagosToday()
    const from = request.nextUrl.searchParams.get('from') || today
    const to = request.nextUrl.searchParams.get('to') || from
    if (!DATE.test(from) || !DATE.test(to) || from > to) {
      return new NextResponse('Give from and to as YYYY-MM-DD, from on or before to.', { status: 400, headers: NO_STORE })
    }
    const days = (parseDateOnly(to).getTime() - parseDateOnly(from).getTime()) / 86_400_000
    if (days > MAX_DAYS) {
      return new NextResponse(`Export at most ${MAX_DAYS} days at a time.`, { status: 400, headers: NO_STORE })
    }
    const csv = await buildReconciliationExportCsv(prisma, from, to)
    await recordAuditEvent({
      actorId: actor.id,
      actorRole: actor.role,
      action: AuditAction.RECONCILIATION_EXPORTED,
      entityType: 'BankReconciliation',
      outcome: AuditOutcome.SUCCESS,
      metadata: { from: formatDateOnly(parseDateOnly(from)), to: formatDateOnly(parseDateOnly(to)) },
    })
    return new NextResponse(csv, {
      status: 200,
      headers: {
        ...NO_STORE,
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="cash-movements-${from}-to-${to}.csv"`,
      },
    })
  } catch (error) {
    if (error instanceof AuthzError) {
      return new NextResponse(error.message, { status: error.code === 'UNAUTHENTICATED' ? 401 : 403, headers: NO_STORE })
    }
    return new NextResponse('Unable to build the export.', { status: 500, headers: NO_STORE })
  }
}
