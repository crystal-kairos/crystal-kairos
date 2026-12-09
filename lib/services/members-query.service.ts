/**
 * Shared query builder and CSV export service for the admin members directory (UF-07).
 *
 * Kept out of `'use server'` modules so both `models/members/query.ts` (server action for the
 * table) and `app/api/admin/members/export/route.ts` (CSV download route) share the exact same
 * filter, search, and sort rules.
 */

import { Prisma } from '@/generated/prisma/client'
import { Gender, MembershipStatus, UserRole } from '@/generated/prisma/enums'
import { prisma } from '@/lib/prisma'
import { buildMembersCsv, type MemberExportRow } from '@/lib/domain/members-export'
import { instantRangeFilter, pickSortDirection, pickSortField } from '@/lib/domain/pagination'

/** Columns of the admin members table that can be sorted (P5-03 / UF-07). */
export const MEMBER_SORT_FIELDS = [
  'createdAt',
  'name',
  'email',
  'gender',
  'phone',
  'status',
  'membershipNumber',
] as const

export type MemberSortField = (typeof MEMBER_SORT_FIELDS)[number]

export interface MembersQueryFilters {
  status?: MembershipStatus | null
  search?: string | null
  gender?: Gender | null
  createdFrom?: Date | string | null
  createdTo?: Date | string | null
  ids?: readonly string[] | null
}

export const MEMBER_LIST_SELECT = {
  id: true,
  name: true,
  email: true,
  createdAt: true,
  userInfo: {
    select: {
      phoneNumber: true,
      gender: true,
    },
  },
  membership: {
    select: {
      status: true,
      interests: true,
      membershipNumber: true,
      legacyMembershipNumber: true,
    },
  },
} satisfies Prisma.UserSelect

export function resolveMemberSort(
  sortField?: unknown,
  sortDirection?: unknown,
): { sortField: MemberSortField; sortDirection: 'asc' | 'desc' } {
  return {
    sortField: pickSortField(sortField, MEMBER_SORT_FIELDS, 'createdAt'),
    // UF-07: default sort is newest first (createdAt desc).
    sortDirection: pickSortDirection(sortDirection, 'desc'),
  }
}

export function memberOrderBy(
  field: MemberSortField,
  dir: 'asc' | 'desc',
): Prisma.UserOrderByWithRelationInput[] {
  const primary: Prisma.UserOrderByWithRelationInput =
    field === 'gender'
      ? { userInfo: { gender: dir } }
      : field === 'phone'
        ? { userInfo: { phoneNumber: dir } }
        : field === 'status'
          ? { membership: { status: dir } }
          : field === 'membershipNumber'
            ? { membership: { membershipNumber: dir } }
            : { [field]: dir }
  // The id breaks ties so pages and exports never repeat or skip a member.
  return [primary, { id: dir }]
}

function buildCreatedAtRange(
  from?: Date | string | null,
  to?: Date | string | null,
): Prisma.DateTimeFilter | undefined {
  if (!from && !to) return undefined

  if (typeof from === 'string' || typeof to === 'string') {
    const range = instantRangeFilter(from ?? null, to ?? null)
    return range
  }

  const out: Prisma.DateTimeFilter = {}
  if (from instanceof Date && !Number.isNaN(from.getTime())) {
    out.gte = new Date(new Date(from).setHours(0, 0, 0, 0))
  }
  if (to instanceof Date && !Number.isNaN(to.getTime())) {
    out.lte = new Date(new Date(to).setHours(23, 59, 59, 999))
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function buildMembersWhere(filters: MembersQueryFilters): Prisma.UserWhereInput {
  const cleanIds = filters.ids
    ? Array.from(new Set(filters.ids.map((id) => id.trim()).filter(Boolean)))
    : []

  if (cleanIds.length > 0) {
    return {
      role: UserRole.USER,
      id: { in: cleanIds },
    }
  }

  const trimmedSearch = filters.search?.trim() || ''
  const createdAt = buildCreatedAtRange(filters.createdFrom, filters.createdTo)

  return {
    role: UserRole.USER,
    ...(filters.status ? { membership: { status: filters.status } } : {}),
    ...(trimmedSearch
      ? {
          OR: [
            { name: { contains: trimmedSearch, mode: 'insensitive' } },
            { email: { contains: trimmedSearch, mode: 'insensitive' } },
            {
              membership: {
                membershipNumber: { contains: trimmedSearch, mode: 'insensitive' },
              },
            },
            {
              membership: {
                legacyMembershipNumber: { contains: trimmedSearch, mode: 'insensitive' },
              },
            },
          ],
        }
      : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(filters.gender ? { userInfo: { gender: filters.gender } } : {}),
  }
}

const EXPORT_BATCH_SIZE = 1000
export const EXPORT_MAX_ROWS = 50_000

export interface MembersExportResult {
  csv: string
  rowCount: number
  /** UF-14: true when more matching members existed beyond `maxRows` and were omitted. */
  truncated: boolean
  maxRows: number
  scope: 'SELECTED' | 'FILTERED'
  sortField: MemberSortField
  sortDirection: 'asc' | 'desc'
}

/**
 * Fetches all matching members (across all pages, or only the selected IDs) in the active table
 * sort order and renders them to a UTF-8 BOM CSV with no bank details.
 */
export async function buildMembersExportCsv(
  params: MembersQueryFilters & {
    sortField?: unknown
    sortDirection?: unknown
  },
  db: typeof prisma = prisma,
  options?: { maxRows?: number },
): Promise<MembersExportResult> {
  const maxRows =
    options?.maxRows && Number.isFinite(options.maxRows) && options.maxRows > 0
      ? Math.floor(options.maxRows)
      : EXPORT_MAX_ROWS
  const { sortField, sortDirection } = resolveMemberSort(
    params.sortField,
    params.sortDirection,
  )
  const cleanIds = params.ids
    ? Array.from(new Set(params.ids.map((id) => id.trim()).filter(Boolean)))
    : []
  const scope: 'SELECTED' | 'FILTERED' = cleanIds.length > 0 ? 'SELECTED' : 'FILTERED'
  const where = buildMembersWhere({ ...params, ids: cleanIds })
  const orderBy = memberOrderBy(sortField, sortDirection)

  const rows: MemberExportRow[] = []
  let skip = 0
  let hitBatchShortfall = false
  while (rows.length < maxRows) {
    const take = Math.min(EXPORT_BATCH_SIZE, maxRows - rows.length)
    const batch = await db.user.findMany({
      where,
      select: MEMBER_LIST_SELECT,
      orderBy,
      skip,
      take,
    })

    for (const member of batch) {
      rows.push({
        name: member.name,
        membershipNumber: member.membership?.membershipNumber ?? null,
        legacyMembershipNumber: member.membership?.legacyMembershipNumber ?? null,
        gender: member.userInfo?.gender ?? null,
        email: member.email,
        phone: member.userInfo?.phoneNumber ?? null,
        status: member.membership?.status ?? MembershipStatus.PENDING,
        createdAt: member.createdAt,
      })
    }

    if (batch.length < take) {
      hitBatchShortfall = true
      break
    }
    skip += batch.length
  }

  let truncated = false
  if (!hitBatchShortfall && rows.length >= maxRows) {
    const extra = await db.user.findFirst({
      where,
      select: { id: true },
      orderBy,
      skip: maxRows,
    })
    truncated = extra !== null
  }

  return {
    csv: buildMembersCsv(rows),
    rowCount: rows.length,
    truncated,
    maxRows,
    scope,
    sortField,
    sortDirection,
  }
}
