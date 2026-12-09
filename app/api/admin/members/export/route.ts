import { NextRequest, NextResponse } from 'next/server'
import { AdminPermission, Gender, MembershipStatus } from '@/generated/prisma/enums'
import { AuthzError, requirePermission } from '@/lib/authz/guards'
import { lagosToday } from '@/lib/domain/dates'
import { prisma } from '@/lib/prisma'
import { AuditAction, AuditOutcome, recordAuditEvent } from '@/lib/services/audit.service'
import { buildMembersExportCsv } from '@/lib/services/members-query.service'

const NO_STORE = {
  'Cache-Control': 'private, no-store, max-age=0',
  Pragma: 'no-cache',
}

const VALID_STATUSES = new Set<string>(Object.values(MembershipStatus))
const VALID_GENDERS = new Set<string>(Object.values(Gender))
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/
const MAX_SELECTED_IDS = 10_000

interface ExportRequestParams {
  search?: string | null
  status?: MembershipStatus | null
  gender?: Gender | null
  createdFrom?: string | null
  createdTo?: string | null
  sortField?: string | null
  sortDirection?: string | null
  ids?: string[]
}

function parseStatus(raw: unknown): MembershipStatus | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const upper = raw.trim().toUpperCase()
  return VALID_STATUSES.has(upper) ? (upper as MembershipStatus) : null
}

function parseGender(raw: unknown): Gender | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const upper = raw.trim().toUpperCase()
  return VALID_GENDERS.has(upper) ? (upper as Gender) : null
}

function parseDateParam(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const trimmed = raw.trim()
  if (DATE_ONLY.test(trimmed)) return trimmed
  const d = new Date(trimmed)
  return Number.isNaN(d.getTime()) ? null : trimmed
}

function parseIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const cleaned = raw
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.trim())
    .filter(Boolean)
  return Array.from(new Set(cleaned)).slice(0, MAX_SELECTED_IDS)
}

async function handleExport(params: ExportRequestParams) {
  try {
    const actor = await requirePermission(AdminPermission.MEMBERS_READ)

    const result = await buildMembersExportCsv(
      {
        search: params.search ?? null,
        status: params.status ?? null,
        gender: params.gender ?? null,
        createdFrom: params.createdFrom ?? null,
        createdTo: params.createdTo ?? null,
        sortField: params.sortField ?? undefined,
        sortDirection: params.sortDirection ?? undefined,
        ids: params.ids,
      },
      prisma,
    )

    await recordAuditEvent({
      actorId: actor.id,
      actorRole: actor.role,
      action: AuditAction.MEMBERS_EXPORTED,
      entityType: 'Membership',
      outcome: AuditOutcome.SUCCESS,
      metadata: {
        rowCount: result.rowCount,
        truncated: result.truncated,
        maxRows: result.maxRows,
        scope: result.scope,
        selectedCount: params.ids?.length ?? 0,
        hasSearch: Boolean(params.search?.trim()),
        status: params.status ?? null,
        gender: params.gender ?? null,
        createdFrom: params.createdFrom ?? null,
        createdTo: params.createdTo ?? null,
        sortField: result.sortField,
        sortDirection: result.sortDirection,
      },
    })

    const today = lagosToday()
    const filename =
      result.scope === 'SELECTED'
        ? `members-selected-${today}.csv`
        : `members-${today}.csv`

    const headers: Record<string, string> = {
      ...NO_STORE,
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'X-Export-Row-Count': String(result.rowCount),
    }
    if (result.truncated) {
      headers['X-Export-Truncated'] = 'true'
      headers['X-Export-Limit'] = String(result.maxRows)
    }

    return new NextResponse(result.csv, {
      status: 200,
      headers,
    })
  } catch (error) {
    if (error instanceof AuthzError) {
      return new NextResponse(error.message, {
        status: error.code === 'UNAUTHENTICATED' ? 401 : 403,
        headers: NO_STORE,
      })
    }
    return new NextResponse('Unable to build the members export.', {
      status: 500,
      headers: NO_STORE,
    })
  }
}

/**
 * UF-07: CSV export of the admin members directory matching the active filters, search and sort
 * (all pages), or only the selected member IDs. Requires `MEMBERS_READ`; audited as `MEMBERS.EXPORTED`.
 */
export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams
  const rawIds = [
    ...sp.getAll('id'),
    ...(sp.get('ids') ? sp.get('ids')!.split(',') : []),
  ]

  return handleExport({
    search: sp.get('search'),
    status: parseStatus(sp.get('status')),
    gender: parseGender(sp.get('gender')),
    createdFrom: parseDateParam(sp.get('createdFrom')),
    createdTo: parseDateParam(sp.get('createdTo')),
    sortField: sp.get('sortField'),
    sortDirection: sp.get('sortDirection'),
    ids: parseIds(rawIds),
  })
}

export async function POST(request: NextRequest) {
  let body: Record<string, unknown> = {}
  try {
    const parsed = await request.json()
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>
    }
  } catch {
    return new NextResponse('Invalid JSON export request.', {
      status: 400,
      headers: NO_STORE,
    })
  }

  return handleExport({
    search: typeof body.search === 'string' ? body.search : null,
    status: parseStatus(body.status),
    gender: parseGender(body.gender),
    createdFrom: parseDateParam(body.createdFrom),
    createdTo: parseDateParam(body.createdTo),
    sortField: typeof body.sortField === 'string' ? body.sortField : null,
    sortDirection: typeof body.sortDirection === 'string' ? body.sortDirection : null,
    ids: parseIds(body.ids),
  })
}
