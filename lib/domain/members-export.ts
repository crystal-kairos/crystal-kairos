/**
 * Pure CSV builder for the admin members export (UF-07).
 *
 * Outputs UTF-8 with BOM (`\uFEFF`) and CRLF line endings so Microsoft Excel opens
 * non-ASCII names cleanly without mangling encoding, and runs every cell through `csvCell`
 * to prevent spreadsheet formula injection. Contains only directory fields shown in the
 * members table (plus the old membership number) and never includes bank account details.
 */

import { csvCell } from '@/lib/domain/csv'

export const UTF8_BOM = '\uFEFF'

export const MEMBERS_EXPORT_HEADERS = [
  'Name',
  'Membership Number',
  'Old Membership Number',
  'Gender',
  'Email',
  'Phone',
  'Status',
  'Date Joined',
] as const

export interface MemberExportRow {
  name: string
  membershipNumber: string | null
  legacyMembershipNumber: string | null
  gender: string | null
  email: string
  phone: string | null
  status: string | null
  createdAt: Date | string
}

const LAGOS_ISO_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Lagos',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

const GENDER_LABELS: Record<string, string> = {
  MALE: 'Male',
  FEMALE: 'Female',
}

const STATUS_LABELS: Record<string, string> = {
  APPROVED: 'Approved',
  PENDING: 'Pending',
  REJECTED: 'Rejected',
  EXPIRED: 'Expired',
}

export function formatMemberExportGender(gender: string | null | undefined): string {
  if (!gender) return ''
  return GENDER_LABELS[gender.toUpperCase()] ?? gender
}

export function formatMemberExportStatus(status: string | null | undefined): string {
  if (!status) return ''
  return STATUS_LABELS[status.toUpperCase()] ?? status
}

export function formatMemberExportDate(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return LAGOS_ISO_DATE.format(date)
}

export function buildMembersCsv(rows: readonly MemberExportRow[]): string {
  const headerLine = MEMBERS_EXPORT_HEADERS.map((h) => csvCell(h)).join(',')
  const dataLines = rows.map((row) =>
    [
      row.name,
      row.membershipNumber ?? '',
      row.legacyMembershipNumber ?? '',
      formatMemberExportGender(row.gender),
      row.email,
      row.phone ?? '',
      formatMemberExportStatus(row.status),
      formatMemberExportDate(row.createdAt),
    ]
      .map((cell) => csvCell(cell))
      .join(','),
  )

  return `${UTF8_BOM}${[headerLine, ...dataLines].join('\r\n')}\r\n`
}
