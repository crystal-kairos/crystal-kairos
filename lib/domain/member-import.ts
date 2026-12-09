/**
 * Pure rules for the pre-launch member import (P5-04). No database access: the service passes in
 * what already exists. File formats are documented in docs/operations/member-import.md.
 */
import { createHash } from 'node:crypto'
import { parseCsvWithHeader, CsvFormatError } from '@/lib/import/csv'
import { normalizePhoneNumber } from '@/lib/domain/eligibility'
import { parseMembershipNumber, formatMembershipNumber } from '@/lib/membership-number'
import { validateLegacyMembershipNumber } from '@/lib/domain/membership-number'

export const MEMBER_COLUMNS = {
  required: ['source_row_id', 'full_name', 'email', 'phone_number'],
  optional: [
    'date_of_birth',
    'gender',
    'address',
    'occupation',
    'membership_number',
    'legacy_membership_number',
    'joined_on',
  ],
} as const

export const BALANCE_COLUMNS = {
  required: ['source_row_id', 'member_source_row_id', 'balance_type', 'amount', 'as_of'],
  optional: ['note'],
} as const

/**
 * Only wallet opening balances are imported in this build (ASSUMPTION OQ-38): money the
 * cooperative holds for a member is credited to their wallet; open savings plans, loans and
 * e-ajo positions are not imported.
 */
export const SUPPORTED_BALANCE_TYPES = ['WALLET'] as const
export type ImportBalanceType = (typeof SUPPORTED_BALANCE_TYPES)[number]

export const MAX_OPENING_BALANCE = 100_000_000

export type ImportFile = 'members' | 'balances'

export interface ImportIssue {
  file: ImportFile
  line: number | null
  sourceRowId: string | null
  code: string
  message: string
}

export interface MemberImportRow {
  line: number
  sourceRowId: string
  name: string
  email: string
  phoneNumber: string
  dateOfBirth: string | null
  gender: 'MALE' | 'FEMALE' | null
  address: string | null
  occupation: string | null
  membershipNumber: string | null
  legacyMembershipNumber: string | null
  joinedOn: string | null
}

export interface OpeningBalanceRow {
  line: number
  sourceRowId: string
  memberSourceRowId: string
  balanceType: ImportBalanceType
  /** Two-decimal string, e.g. "15000.00". */
  amount: string
  asOf: string
  note: string | null
}

const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/
const SOURCE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,63}$/
const AMOUNT_RE = /^\d{1,12}(\.\d{1,2})?$/

/** True for a real calendar date written YYYY-MM-DD. */
export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const d = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value
}

const blank = (v: string | undefined) => (v === undefined || v.trim() === '' ? null : v.trim())

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/**
 * The value the owner approves: it changes if either file or the source label changes, so an
 * apply can only run on exactly the data that was reviewed in the dry run.
 */
export function computeApprovalHash(sourceSystem: string, membersCsv: string, balancesCsv: string | null): string {
  return sha256(['crystal-kairos-import-v1', sourceSystem, sha256(membersCsv), balancesCsv === null ? '' : sha256(balancesCsv)].join('\n'))
}

/** Parses and validates the members file on its own (format, required fields, duplicates within the file). */
export function parseMemberRows(
  csv: string,
  today: string,
): { rows: MemberImportRow[]; issues: ImportIssue[]; recordCount: number } {
  const issues: ImportIssue[] = []
  let records: ReturnType<typeof parseCsvWithHeader>
  try {
    records = parseCsvWithHeader(csv, MEMBER_COLUMNS)
  } catch (e) {
    if (e instanceof CsvFormatError) {
      return { rows: [], recordCount: 0, issues: [{ file: 'members', line: e.line ?? null, sourceRowId: null, code: 'CSV_FORMAT', message: e.message }] }
    }
    throw e
  }

  const rows: MemberImportRow[] = []
  for (const { line, values } of records) {
    const sourceRowId = values.source_row_id
    const add = (code: string, message: string) =>
      issues.push({ file: 'members', line, sourceRowId: sourceRowId || null, code, message })
    const before = issues.length

    if (!SOURCE_ID_RE.test(sourceRowId)) add('INVALID_SOURCE_ROW_ID', 'source_row_id is required (letters, digits, . _ : / -; at most 64 characters).')
    const name = values.full_name.replace(/\s+/g, ' ')
    if (name.length < 2 || name.length > 120) add('INVALID_NAME', 'full_name is required (2–120 characters).')
    const email = values.email.toLowerCase()
    if (!EMAIL_RE.test(email) || email.length > 254) add('INVALID_EMAIL', `email "${values.email}" is not a valid address.`)
    let phoneNumber = ''
    try {
      phoneNumber = normalizePhoneNumber(values.phone_number)
    } catch {
      add('INVALID_PHONE', `phone_number "${values.phone_number}" is not a valid Nigerian (080…) or +country number.`)
    }

    const dateOfBirth = blank(values.date_of_birth)
    if (dateOfBirth && (!isIsoDate(dateOfBirth) || dateOfBirth >= today)) add('INVALID_DATE_OF_BIRTH', 'date_of_birth must be a past date written YYYY-MM-DD.')
    const genderRaw = blank(values.gender)?.toUpperCase() ?? null
    if (genderRaw && genderRaw !== 'MALE' && genderRaw !== 'FEMALE') add('INVALID_GENDER', 'gender must be MALE or FEMALE (or empty).')
    const joinedOn = blank(values.joined_on)
    if (joinedOn && (!isIsoDate(joinedOn) || joinedOn > today)) add('INVALID_JOINED_ON', 'joined_on must be a date written YYYY-MM-DD, not in the future.')

    let membershipNumber = blank(values.membership_number)?.toUpperCase() ?? null
    if (membershipNumber) {
      const seq = parseMembershipNumber(membershipNumber)
      if (seq === null || seq < 1) add('INVALID_MEMBERSHIP_NUMBER', 'membership_number must look like CK-000123 (or be empty to assign the next number).')
      else membershipNumber = formatMembershipNumber(seq)
    }

    const legacyValidation = validateLegacyMembershipNumber(values.legacy_membership_number)
    if (!legacyValidation.valid) {
      add('INVALID_LEGACY_MEMBERSHIP_NUMBER', legacyValidation.error)
    }
    const legacyMembershipNumber = legacyValidation.valid ? legacyValidation.value : null

    if (issues.length === before) {
      rows.push({
        line,
        sourceRowId,
        name,
        email,
        phoneNumber,
        dateOfBirth,
        gender: (genderRaw as 'MALE' | 'FEMALE' | null) ?? null,
        address: blank(values.address),
        occupation: blank(values.occupation),
        membershipNumber,
        legacyMembershipNumber,
        joinedOn,
      })
    }
  }

  // Duplicates inside the file are reported on every row after the first.
  for (const [key, label, caseInsensitive] of [
    ['sourceRowId', 'source_row_id', false],
    ['email', 'email', false],
    ['phoneNumber', 'phone_number', false],
    ['membershipNumber', 'membership_number', false],
    ['legacyMembershipNumber', 'legacy_membership_number', true],
  ] as const) {
    const first = new Map<string, number>()
    for (const r of rows) {
      const v = r[key]
      if (!v) continue
      const norm = caseInsensitive ? v.toLowerCase() : v
      const at = first.get(norm)
      if (at === undefined) first.set(norm, r.line)
      else issues.push({ file: 'members', line: r.line, sourceRowId: r.sourceRowId, code: 'DUPLICATE_IN_FILE', message: `${label} "${v}" repeats line ${at}.` })
    }
  }
  return { rows, issues, recordCount: records.length }
}

/** Parses and validates the opening-balance file on its own. */
export function parseOpeningBalanceRows(
  csv: string,
  today: string,
): { rows: OpeningBalanceRow[]; issues: ImportIssue[]; recordCount: number } {
  const issues: ImportIssue[] = []
  let records: ReturnType<typeof parseCsvWithHeader>
  try {
    records = parseCsvWithHeader(csv, BALANCE_COLUMNS)
  } catch (e) {
    if (e instanceof CsvFormatError) {
      return { rows: [], recordCount: 0, issues: [{ file: 'balances', line: e.line ?? null, sourceRowId: null, code: 'CSV_FORMAT', message: e.message }] }
    }
    throw e
  }
  const rows: OpeningBalanceRow[] = []
  const seen = new Map<string, number>()
  for (const { line, values } of records) {
    const sourceRowId = values.source_row_id
    const add = (code: string, message: string) =>
      issues.push({ file: 'balances', line, sourceRowId: sourceRowId || null, code, message })
    const before = issues.length

    if (!SOURCE_ID_RE.test(sourceRowId)) add('INVALID_SOURCE_ROW_ID', 'source_row_id is required (letters, digits, . _ : / -; at most 64 characters).')
    else if (seen.has(sourceRowId)) add('DUPLICATE_IN_FILE', `source_row_id "${sourceRowId}" repeats line ${seen.get(sourceRowId)}.`)
    else seen.set(sourceRowId, line)
    if (!SOURCE_ID_RE.test(values.member_source_row_id)) add('INVALID_MEMBER_REFERENCE', 'member_source_row_id must name a row of the members file.')
    const type = values.balance_type.toUpperCase()
    if (!(SUPPORTED_BALANCE_TYPES as readonly string[]).includes(type)) {
      add('UNSUPPORTED_BALANCE_TYPE', `balance_type "${values.balance_type}" is not supported; only WALLET opening balances are imported (OQ-38).`)
    }
    const amountRaw = values.amount
    let amount = ''
    if (!AMOUNT_RE.test(amountRaw)) add('INVALID_AMOUNT', `amount "${amountRaw}" must be a plain number with at most 2 decimals (no commas or ₦).`)
    else {
      const n = Number(amountRaw)
      if (!(n > 0)) add('INVALID_AMOUNT', 'amount must be greater than zero.')
      else if (n > MAX_OPENING_BALANCE) add('AMOUNT_TOO_LARGE', `amount is above ₦${MAX_OPENING_BALANCE.toLocaleString('en-NG')}; check the source.`)
      else amount = n.toFixed(2)
    }
    if (!isIsoDate(values.as_of) || values.as_of > today) add('INVALID_AS_OF', 'as_of must be a date written YYYY-MM-DD, not in the future.')

    if (issues.length === before) {
      rows.push({
        line,
        sourceRowId,
        memberSourceRowId: values.member_source_row_id,
        balanceType: type as ImportBalanceType,
        amount,
        asOf: values.as_of,
        note: blank(values.note),
      })
    }
  }
  return { rows, issues, recordCount: records.length }
}

/** Adds two-decimal money strings without floating-point error. */
export function sumMoney(amounts: string[]): string {
  let kobo = BigInt(0)
  for (const a of amounts) {
    const [whole, frac = ''] = a.split('.')
    kobo += BigInt(whole) * BigInt(100) + BigInt((frac + '00').slice(0, 2))
  }
  const sign = kobo < BigInt(0) ? '-' : ''
  const abs = kobo < BigInt(0) ? -kobo : kobo
  return `${sign}${abs / BigInt(100)}.${String(abs % BigInt(100)).padStart(2, '0')}`
}
