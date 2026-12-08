/**
 * Pre-launch import of existing cooperative members and their opening balances (P5-04).
 *
 * - `planMemberImport` is the dry run: it validates both CSV files, checks them against the
 *   database, and returns a report with source totals and the approval hash. It writes nothing.
 * - `applyMemberImport` needs the OWNER and the approval hash from the dry run, so it only runs on
 *   exactly the data that was reviewed. Each source row is stored in `ImportedRecord`
 *   (unique per source row), so re-running the same files creates nothing twice.
 * - Opening balances are reviewed journal entries: Dr `OPENING_BALANCE_EQUITY` / Cr the member's
 *   wallet (`MEMBER_WALLET_LIABILITY`), dated `as_of`, with the source row in the description.
 *   Receipts are never turned into confirmed deposits.
 *
 * Formats and the procedure: docs/operations/member-import.md.
 */
import { prisma } from '@/lib/prisma'
import { Prisma } from '@/generated/prisma/client'
import {
  LedgerAccountType,
  MembershipStatus,
  PasswordSetupTokenPurpose,
  NotificationEventType,
  UserRole,
} from '@/generated/prisma/enums'
import { AppError } from '@/lib/errors/app-error'
import { lockMembers } from '@/lib/db/concurrency'
import { postJournalEntry } from '@/lib/services/ledger.service'
import { assertNoSettlementCase } from '@/lib/services/settlement-freeze'
import { recordAuditEvent, AuditAction, AuditOutcome } from '@/lib/services/audit.service'
import { getNextMembershipNumber } from '@/lib/membership-number'
import { issuePasswordSetupToken } from '@/lib/authz/tokens'
import { lagosToday } from '@/lib/domain/dates'
import {
  computeApprovalHash,
  parseMemberRows,
  parseOpeningBalanceRows,
  sha256,
  sumMoney,
  SUPPORTED_BALANCE_TYPES,
  type ImportIssue,
  type MemberImportRow,
  type OpeningBalanceRow,
} from '@/lib/domain/member-import'

type Db = typeof prisma

export const IMPORT_SOURCE_KIND = { MEMBER: 'MEMBER', OPENING_BALANCE: 'OPENING_BALANCE' } as const
export const OPENING_BALANCE_SOURCE_TYPE = 'OPENING_BALANCE'

const SOURCE_SYSTEM_RE = /^[a-z0-9][a-z0-9._-]{1,47}$/

export interface MemberImportInput {
  /** Label for where the records come from, e.g. "ledger-book-2026" (lower case, 2–48 chars). */
  sourceSystem: string
  membersCsv: string
  balancesCsv: string | null
  /** Lagos calendar date used for "not in the future" checks; defaults to today. */
  today?: string
}

export interface MemberImportPlan {
  sourceSystem: string
  approvalHash: string
  membersFileSha256: string
  balancesFileSha256: string | null
  canApply: boolean
  issues: ImportIssue[]
  members: { rows: number; toCreate: number; alreadyImported: number; invalid: number }
  balances: { rows: number; toPost: number; alreadyImported: number; invalid: number }
  /** Totals per balance type over every valid row of the source file. */
  sourceTotals: Record<string, string>
  /** Totals of the rows this run would post. */
  toPostTotals: Record<string, string>
  /** Totals already posted by earlier runs for these source rows. */
  alreadyImportedTotals: Record<string, string>
  /** Internal: rows to write (not part of the printed report). */
  work: {
    members: MemberImportRow[]
    balances: Array<OpeningBalanceRow & { existingMemberId: string | null }>
  }
}

function assertSourceSystem(sourceSystem: string) {
  if (!SOURCE_SYSTEM_RE.test(sourceSystem)) {
    throw new AppError(
      'INVALID_SOURCE_SYSTEM',
      'The source label must be 2–48 characters: lower-case letters, digits, ".", "_" or "-" (e.g. "ledger-book-2026").',
    )
  }
}

const emptyTotals = () => Object.fromEntries(SUPPORTED_BALANCE_TYPES.map((t) => [t, '0.00'])) as Record<string, string>

function totalsOf(rows: OpeningBalanceRow[]): Record<string, string> {
  const out = emptyTotals()
  for (const t of SUPPORTED_BALANCE_TYPES) out[t] = sumMoney(rows.filter((r) => r.balanceType === t).map((r) => r.amount))
  return out
}

/** Dry run: validates the files against each other and the database. Writes nothing. */
export async function planMemberImport(input: MemberImportInput, db: Db = prisma): Promise<MemberImportPlan> {
  assertSourceSystem(input.sourceSystem)
  const today = input.today ?? lagosToday()
  const members = parseMemberRows(input.membersCsv, today)
  const balances = input.balancesCsv === null ? { rows: [], issues: [], recordCount: 0 } : parseOpeningBalanceRows(input.balancesCsv, today)
  const issues: ImportIssue[] = [...members.issues, ...balances.issues]

  // Rows that earlier runs already imported.
  const imported = await db.importedRecord.findMany({
    where: {
      sourceSystem: input.sourceSystem,
      OR: [
        { sourceKind: IMPORT_SOURCE_KIND.MEMBER, sourceRowId: { in: members.rows.map((r) => r.sourceRowId) } },
        { sourceKind: IMPORT_SOURCE_KIND.MEMBER, sourceRowId: { in: balances.rows.map((r) => r.memberSourceRowId) } },
        { sourceKind: IMPORT_SOURCE_KIND.OPENING_BALANCE, sourceRowId: { in: balances.rows.map((r) => r.sourceRowId) } },
      ],
    },
    select: { sourceKind: true, sourceRowId: true, entityId: true },
  })
  const importedMember = new Map(
    imported.filter((r) => r.sourceKind === IMPORT_SOURCE_KIND.MEMBER).map((r) => [r.sourceRowId, r.entityId]),
  )
  const importedBalance = new Map(
    imported.filter((r) => r.sourceKind === IMPORT_SOURCE_KIND.OPENING_BALANCE).map((r) => [r.sourceRowId, r.entityId]),
  )

  // New member rows must not collide with anyone already in the database.
  const newMembers = members.rows.filter((r) => !importedMember.has(r.sourceRowId))
  const requestedLegacyNumbers = newMembers
    .map((r) => r.legacyMembershipNumber)
    .filter((n): n is string => !!n)
  const [usersByEmail, infosByPhone, membershipsByNumber, membershipsByLegacy] = await Promise.all([
    db.user.findMany({ where: { email: { in: newMembers.map((r) => r.email) } }, select: { email: true, role: true } }),
    db.userInfo.findMany({ where: { phoneNumber: { in: newMembers.map((r) => r.phoneNumber) } }, select: { phoneNumber: true } }),
    db.membership.findMany({
      where: { membershipNumber: { in: newMembers.map((r) => r.membershipNumber).filter((n): n is string => !!n) } },
      select: { membershipNumber: true },
    }),
    requestedLegacyNumbers.length > 0
      ? db.membership.findMany({
          where: {
            OR: requestedLegacyNumbers.map((n) => ({
              legacyMembershipNumber: { equals: n, mode: 'insensitive' },
            })),
          },
          select: { legacyMembershipNumber: true },
        })
      : Promise.resolve([]),
  ])
  const emailRole = new Map(usersByEmail.map((u) => [u.email.toLowerCase(), u.role]))
  const phones = new Set(infosByPhone.map((i) => i.phoneNumber))
  const numbers = new Set(membershipsByNumber.map((m) => m.membershipNumber))
  const legacyNumbers = new Set(
    membershipsByLegacy
      .map((m) => m.legacyMembershipNumber?.toLowerCase())
      .filter((n): n is string => !!n),
  )
  const toCreate: MemberImportRow[] = []
  for (const r of newMembers) {
    const before = issues.length
    const role = emailRole.get(r.email)
    if (role) {
      issues.push({
        file: 'members',
        line: r.line,
        sourceRowId: r.sourceRowId,
        code: role === UserRole.USER ? 'EXISTING_MEMBER_EMAIL' : 'STAFF_EMAIL',
        message:
          role === UserRole.USER
            ? 'A member with this email already exists in the app (not created by this import). Remove the row or merge by hand.'
            : 'This email belongs to a staff account; staff are never members (D-15).',
      })
    }
    if (phones.has(r.phoneNumber)) {
      issues.push({ file: 'members', line: r.line, sourceRowId: r.sourceRowId, code: 'EXISTING_PHONE', message: 'Another account already uses this phone number.' })
    }
    if (r.membershipNumber && numbers.has(r.membershipNumber)) {
      issues.push({ file: 'members', line: r.line, sourceRowId: r.sourceRowId, code: 'EXISTING_MEMBERSHIP_NUMBER', message: `Membership number ${r.membershipNumber} is already in use.` })
    }
    if (r.legacyMembershipNumber && legacyNumbers.has(r.legacyMembershipNumber.toLowerCase())) {
      issues.push({ file: 'members', line: r.line, sourceRowId: r.sourceRowId, code: 'EXISTING_LEGACY_MEMBERSHIP_NUMBER', message: `Old membership number ${r.legacyMembershipNumber} is already in use.` })
    }
    if (issues.length === before) toCreate.push(r)
  }

  // Balance rows must point at a member row that is valid here or was imported before.
  const validMemberIds = new Set(members.rows.map((r) => r.sourceRowId))
  // A row that failed validation still "exists" in the file: report it as invalid, not missing.
  const memberRowIdsInFile = new Set(members.issues.map((i) => i.sourceRowId).filter((id): id is string => !!id))
  const blocked = new Set(issues.filter((i) => i.file === 'members' && i.sourceRowId).map((i) => i.sourceRowId as string))
  const toPost: Array<OpeningBalanceRow & { existingMemberId: string | null }> = []
  const alreadyPosted: OpeningBalanceRow[] = []
  for (const b of balances.rows) {
    if (importedBalance.has(b.sourceRowId)) {
      alreadyPosted.push(b)
      continue
    }
    const existingMemberId = importedMember.get(b.memberSourceRowId) ?? null
    if (!existingMemberId) {
      if (!validMemberIds.has(b.memberSourceRowId) && !memberRowIdsInFile.has(b.memberSourceRowId)) {
        issues.push({ file: 'balances', line: b.line, sourceRowId: b.sourceRowId, code: 'MEMBER_NOT_FOUND', message: `member_source_row_id "${b.memberSourceRowId}" is not in the members file.` })
        continue
      }
      if (blocked.has(b.memberSourceRowId) || !validMemberIds.has(b.memberSourceRowId)) {
        issues.push({ file: 'balances', line: b.line, sourceRowId: b.sourceRowId, code: 'MEMBER_ROW_INVALID', message: `The member row "${b.memberSourceRowId}" has errors; fix it first.` })
        continue
      }
    }
    toPost.push({ ...b, existingMemberId })
  }

  issues.sort((a, b) => (a.file === b.file ? (a.line ?? 0) - (b.line ?? 0) : a.file === 'members' ? -1 : 1))
  const invalidMembers = new Set(issues.filter((i) => i.file === 'members').map((i) => `${i.line}`)).size
  const invalidBalances = new Set(issues.filter((i) => i.file === 'balances').map((i) => `${i.line}`)).size

  return {
    sourceSystem: input.sourceSystem,
    approvalHash: computeApprovalHash(input.sourceSystem, input.membersCsv, input.balancesCsv),
    membersFileSha256: sha256(input.membersCsv),
    balancesFileSha256: input.balancesCsv === null ? null : sha256(input.balancesCsv),
    canApply: issues.length === 0,
    issues,
    members: {
      rows: members.recordCount,
      toCreate: issues.length === 0 ? toCreate.length : 0,
      alreadyImported: members.rows.length - newMembers.length,
      invalid: invalidMembers,
    },
    balances: {
      rows: balances.recordCount,
      toPost: issues.length === 0 ? toPost.length : 0,
      alreadyImported: alreadyPosted.length,
      invalid: invalidBalances,
    },
    sourceTotals: totalsOf(balances.rows),
    toPostTotals: totalsOf(toPost),
    alreadyImportedTotals: totalsOf(alreadyPosted),
    work: { members: toCreate, balances: toPost },
  }
}

/** The report printed by the script (no internal work lists, no personal data beyond source ids). */
export function toPrintableReport(plan: MemberImportPlan) {
  const { work: _work, ...report } = plan
  void _work
  return report
}

async function requireActiveOwner(db: Db, ownerId: string) {
  const owner = await db.user.findUnique({ where: { id: ownerId }, select: { id: true, role: true, isActive: true } })
  if (!owner || owner.role !== UserRole.OWNER || !owner.isActive) {
    throw new AppError('OWNER_REQUIRED', 'Only the active OWNER can approve and apply an import.', { statusCode: 403 })
  }
  return owner
}

export interface MemberImportResult {
  batchId: string | null
  membersCreated: number
  balancesPosted: number
  reconciliation: ImportReconciliation
}

/**
 * Applies a reviewed import. Refuses when the dry run has any issue, or when `approvalHash` is not
 * the hash of these exact files. Idempotent: rows already imported are skipped.
 */
export async function applyMemberImport(
  input: MemberImportInput & { approvalHash: string; ownerId: string },
  db: Db = prisma,
): Promise<MemberImportResult> {
  const owner = await requireActiveOwner(db, input.ownerId)
  const plan = await planMemberImport(input, db)
  if (!plan.canApply) {
    throw new AppError('IMPORT_HAS_ERRORS', `The import has ${plan.issues.length} issue(s); fix them and run the dry run again.`, { statusCode: 422 })
  }
  if (plan.approvalHash !== input.approvalHash.trim().toLowerCase()) {
    throw new AppError(
      'APPROVAL_MISMATCH',
      'The approval hash does not match these files. Run the dry run again and approve the hash it prints.',
      { statusCode: 409 },
    )
  }
  if (plan.work.members.length === 0 && plan.work.balances.length === 0) {
    return { batchId: null, membersCreated: 0, balancesPosted: 0, reconciliation: await reconcileImport(input, db) }
  }

  const batch = await db.importBatch.create({
    data: {
      sourceSystem: plan.sourceSystem,
      approvalHash: plan.approvalHash,
      membersFileSha256: plan.membersFileSha256,
      balancesFileSha256: plan.balancesFileSha256,
      approvedById: owner.id,
      summary: { status: 'APPLYING', members: plan.members, balances: plan.balances, sourceTotals: plan.sourceTotals },
    },
  })

  const memberIdBySource = new Map<string, string>()
  let membersCreated = 0
  for (const row of plan.work.members) {
    const userId = await importOneMember(db, { row, sourceSystem: plan.sourceSystem, batchId: batch.id, ownerId: owner.id })
    if (userId.created) membersCreated++
    memberIdBySource.set(row.sourceRowId, userId.id)
  }

  let balancesPosted = 0
  for (const row of plan.work.balances) {
    const memberId = row.existingMemberId ?? memberIdBySource.get(row.memberSourceRowId)
    if (!memberId) throw new AppError('MEMBER_NOT_FOUND', `No member for balance row ${row.sourceRowId}.`)
    const posted = await postOpeningBalance(db, { row, memberId, sourceSystem: plan.sourceSystem, batchId: batch.id, ownerId: owner.id })
    if (posted) balancesPosted++
  }

  const reconciliation = await reconcileImport(input, db)
  await db.importBatch.update({
    where: { id: batch.id },
    data: {
      summary: {
        status: 'APPLIED',
        members: plan.members,
        balances: plan.balances,
        membersCreated,
        balancesPosted,
        sourceTotals: plan.sourceTotals,
        importedTotals: reconciliation.importedTotals,
        matches: reconciliation.matches,
      } as Prisma.InputJsonValue,
    },
  })
  await recordAuditEvent({
    actorId: owner.id,
    actorRole: UserRole.OWNER,
    action: AuditAction.IMPORT_BATCH_APPLIED,
    entityType: 'ImportBatch',
    entityId: batch.id,
    outcome: AuditOutcome.SUCCESS,
    metadata: {
      sourceSystem: plan.sourceSystem,
      approvalHash: plan.approvalHash,
      membersCreated,
      balancesPosted,
      matches: reconciliation.matches,
    },
  })
  return { batchId: batch.id, membersCreated, balancesPosted, reconciliation }
}

async function importOneMember(
  db: Db,
  p: { row: MemberImportRow; sourceSystem: string; batchId: string; ownerId: string },
): Promise<{ id: string; created: boolean }> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.$transaction(async (tx) => {
        const existing = await tx.importedRecord.findUnique({
          where: {
            sourceSystem_sourceKind_sourceRowId: {
              sourceSystem: p.sourceSystem,
              sourceKind: IMPORT_SOURCE_KIND.MEMBER,
              sourceRowId: p.row.sourceRowId,
            },
          },
        })
        if (existing) return { id: existing.entityId, created: false }

        const membershipNumber = p.row.membershipNumber ?? (await getNextMembershipNumber(tx as unknown as Db))
        const approvedAt = p.row.joinedOn ? new Date(`${p.row.joinedOn}T00:00:00.000Z`) : new Date()
        const user = await tx.user.create({
          data: {
            name: p.row.name,
            email: p.row.email,
            role: UserRole.USER,
            passwordHash: null,
            hasSetPassword: false,
            userInfo: {
              create: {
                phoneNumber: p.row.phoneNumber,
                address: p.row.address,
                occupation: p.row.occupation,
                gender: p.row.gender,
                dateOfBirth: p.row.dateOfBirth ? new Date(`${p.row.dateOfBirth}T00:00:00.000Z`) : null,
              },
            },
            membership: {
              create: {
                membershipNumber,
                legacyMembershipNumber: p.row.legacyMembershipNumber,
                status: MembershipStatus.APPROVED,
                approvedAt,
                approvedBy: p.ownerId,
              },
            },
          },
          select: { id: true },
        })
        await tx.importedRecord.create({
          data: {
            batchId: p.batchId,
            sourceSystem: p.sourceSystem,
            sourceKind: IMPORT_SOURCE_KIND.MEMBER,
            sourceRowId: p.row.sourceRowId,
            entityType: 'User',
            entityId: user.id,
          },
        })
        await recordAuditEvent(
          {
            actorId: p.ownerId,
            actorRole: UserRole.OWNER,
            affectedUserId: user.id,
            action: AuditAction.IMPORT_MEMBER_CREATED,
            entityType: 'User',
            entityId: user.id,
            outcome: AuditOutcome.SUCCESS,
            metadata: {
              batchId: p.batchId,
              sourceSystem: p.sourceSystem,
              sourceRowId: p.row.sourceRowId,
              membershipNumber,
              legacyMembershipNumber: p.row.legacyMembershipNumber,
            },
          },
          tx,
        )
        return { id: user.id, created: true }
      })
    } catch (error) {
      // Another writer took the next membership number: try again with a fresh number.
      const errObj = error as { code?: string; meta?: unknown; message?: string }
      const combined = `${JSON.stringify(errObj?.meta ?? '')} ${errObj?.message ?? ''}`
      const isLegacyCollision = /legacyMembershipNumber/i.test(combined)
      if (errObj?.code === 'P2002' && !p.row.membershipNumber && !isLegacyCollision && attempt < 3) continue
      throw error
    }
  }
}

async function postOpeningBalance(
  db: Db,
  p: { row: OpeningBalanceRow; memberId: string; sourceSystem: string; batchId: string; ownerId: string },
): Promise<boolean> {
  return db.$transaction(async (tx) => {
    await lockMembers(tx, [p.memberId])
    const existing = await tx.importedRecord.findUnique({
      where: {
        sourceSystem_sourceKind_sourceRowId: {
          sourceSystem: p.sourceSystem,
          sourceKind: IMPORT_SOURCE_KIND.OPENING_BALANCE,
          sourceRowId: p.row.sourceRowId,
        },
      },
    })
    if (existing) return false
    await assertNoSettlementCase(tx, p.memberId, 'Posting an opening balance')

    const amount = new Prisma.Decimal(p.row.amount)
    const entry = await postJournalEntry(tx, {
      sourceType: OPENING_BALANCE_SOURCE_TYPE,
      sourceId: p.memberId,
      idempotencyKey: `opening-balance:${p.sourceSystem}:${p.row.sourceRowId}`,
      description: `Opening wallet balance imported from ${p.sourceSystem} row ${p.row.sourceRowId}${p.row.note ? ` — ${p.row.note}` : ''}`.slice(0, 500),
      effectiveDate: new Date(`${p.row.asOf}T00:00:00.000Z`),
      postedById: p.ownerId,
      lines: [
        { accountType: LedgerAccountType.OPENING_BALANCE_EQUITY, debit: amount, credit: 0 },
        {
          accountType: LedgerAccountType.MEMBER_WALLET_LIABILITY,
          debit: 0,
          credit: amount,
          memberId: p.memberId,
          accountRefType: 'WALLET',
          accountRefId: p.memberId,
        },
      ],
    })
    await tx.importedRecord.create({
      data: {
        batchId: p.batchId,
        sourceSystem: p.sourceSystem,
        sourceKind: IMPORT_SOURCE_KIND.OPENING_BALANCE,
        sourceRowId: p.row.sourceRowId,
        entityType: 'JournalEntry',
        entityId: entry.id,
      },
    })
    await recordAuditEvent(
      {
        actorId: p.ownerId,
        actorRole: UserRole.OWNER,
        affectedUserId: p.memberId,
        action: AuditAction.IMPORT_OPENING_BALANCE_POSTED,
        entityType: 'JournalEntry',
        entityId: entry.id,
        outcome: AuditOutcome.SUCCESS,
        metadata: {
          batchId: p.batchId,
          sourceSystem: p.sourceSystem,
          sourceRowId: p.row.sourceRowId,
          balanceType: p.row.balanceType,
          amount: p.row.amount,
          asOf: p.row.asOf,
        },
      },
      tx,
    )
    return true
  })
}

export interface ImportReconciliation {
  sourceSystem: string
  /** Totals per type over the valid rows of the given balances file (null without a file). */
  sourceTotals: Record<string, string> | null
  /** Totals posted for this source system (every applied batch). */
  importedTotals: Record<string, string>
  /** Row-level differences between the file and the ledger. */
  differences: Array<{ sourceRowId: string; issue: 'NOT_IMPORTED' | 'AMOUNT_DIFFERS' | 'NOT_IN_FILE' | 'REVERSED'; expected: string | null; posted: string | null }>
  matches: boolean
}

/**
 * Compares a balances file with what the ledger holds for that source system. Every difference is
 * listed by source row; `matches` is true only when there are none.
 */
export async function reconcileImport(
  input: { sourceSystem: string; balancesCsv: string | null; today?: string },
  db: Db = prisma,
): Promise<ImportReconciliation> {
  assertSourceSystem(input.sourceSystem)
  const records = await db.importedRecord.findMany({
    where: { sourceSystem: input.sourceSystem, sourceKind: IMPORT_SOURCE_KIND.OPENING_BALANCE },
    select: { sourceRowId: true, entityId: true },
  })
  const entries = await db.journalEntry.findMany({
    where: { id: { in: records.map((r) => r.entityId) } },
    select: {
      id: true,
      reversedBy: { select: { id: true } },
      lines: { where: { accountType: LedgerAccountType.MEMBER_WALLET_LIABILITY }, select: { credit: true } },
    },
  })
  const postedBySource = new Map<string, { amount: string; reversed: boolean }>()
  const entryById = new Map(entries.map((e) => [e.id, e]))
  for (const r of records) {
    const e = entryById.get(r.entityId)
    if (!e) continue
    const amount = e.lines.reduce((acc, l) => acc.plus(l.credit), new Prisma.Decimal(0)).toFixed(2)
    postedBySource.set(r.sourceRowId, { amount, reversed: e.reversedBy !== null })
  }
  const importedTotals = emptyTotals()
  importedTotals.WALLET = sumMoney([...postedBySource.values()].filter((v) => !v.reversed).map((v) => v.amount))

  const differences: ImportReconciliation['differences'] = []
  let sourceTotals: Record<string, string> | null = null
  if (input.balancesCsv !== null) {
    const parsed = parseOpeningBalanceRows(input.balancesCsv, input.today ?? lagosToday())
    sourceTotals = totalsOf(parsed.rows)
    const inFile = new Set<string>()
    for (const row of parsed.rows) {
      inFile.add(row.sourceRowId)
      const posted = postedBySource.get(row.sourceRowId)
      if (!posted) differences.push({ sourceRowId: row.sourceRowId, issue: 'NOT_IMPORTED', expected: row.amount, posted: null })
      else if (posted.reversed) differences.push({ sourceRowId: row.sourceRowId, issue: 'REVERSED', expected: row.amount, posted: posted.amount })
      else if (posted.amount !== row.amount) differences.push({ sourceRowId: row.sourceRowId, issue: 'AMOUNT_DIFFERS', expected: row.amount, posted: posted.amount })
    }
    for (const [sourceRowId, posted] of postedBySource) {
      if (!inFile.has(sourceRowId)) differences.push({ sourceRowId, issue: 'NOT_IN_FILE', expected: null, posted: posted.amount })
    }
  }
  return {
    sourceSystem: input.sourceSystem,
    sourceTotals,
    importedTotals,
    differences,
    matches: differences.length === 0 && (sourceTotals === null || sourceTotals.WALLET === importedTotals.WALLET),
  }
}

/**
 * Sends the "set your password" account email to imported members of a source system who have not
 * activated yet. Separate from `applyMemberImport` so the owner chooses when members are contacted.
 */
export async function sendImportActivationEmails(
  input: { sourceSystem: string; ownerId: string },
  db: Db = prisma,
): Promise<{ sent: number; skipped: number; failed: number }> {
  assertSourceSystem(input.sourceSystem)
  const owner = await requireActiveOwner(db, input.ownerId)
  const records = await db.importedRecord.findMany({
    where: { sourceSystem: input.sourceSystem, sourceKind: IMPORT_SOURCE_KIND.MEMBER },
    select: { entityId: true },
  })
  const users = await db.user.findMany({
    where: { id: { in: records.map((r) => r.entityId) } },
    select: { id: true, name: true, email: true, hasSetPassword: true, isActive: true },
  })
  const { sendAccountEmail, getAppBaseUrl } = await import('@/features/notification/templates/template.service')
  const appUrl = getAppBaseUrl().replace(/\/+$/, '')
  let sent = 0
  let skipped = 0
  let failed = 0
  for (const u of users) {
    if (u.hasSetPassword || !u.isActive) {
      skipped++
      continue
    }
    try {
      const issued = await issuePasswordSetupToken({ userId: u.id, purpose: PasswordSetupTokenPurpose.SET_PASSWORD, createdById: owner.id }, db)
      const res = await sendAccountEmail({
        key: 'member-account-created',
        to: u.email,
        recipientId: u.id,
        type: NotificationEventType.CUSTOM,
        variables: { memberName: u.name, setPasswordUrl: `${appUrl}/set-password?token=${encodeURIComponent(issued.rawToken)}` },
        triggeredBy: owner.id,
      })
      if (res.success) sent++
      else failed++
    } catch {
      failed++
    }
  }
  await recordAuditEvent({
    actorId: owner.id,
    actorRole: UserRole.OWNER,
    action: AuditAction.IMPORT_ACTIVATION_SENT,
    entityType: 'ImportBatch',
    entityId: null,
    outcome: failed > 0 ? AuditOutcome.FAILURE : AuditOutcome.SUCCESS,
    metadata: { sourceSystem: input.sourceSystem, sent, skipped, failed },
  })
  return { sent, skipped, failed }
}
