/**
 * P5-04 pre-launch member import: dry run writes nothing and reports problems; the OWNER applies
 * exactly the reviewed files; re-running is idempotent (external source-row IDs); opening balances
 * are journal entries against OPENING_BALANCE_EQUITY; reconciliation reports every difference.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/auth', () => ({ auth: vi.fn(async () => null) }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }))
import { prisma } from '@/lib/prisma'
import { LedgerAccountType, MembershipStatus, UserRole } from '@/generated/prisma/enums'
import { getWalletSummary } from '@/lib/services/wallet.service'
import { applyMemberImport, planMemberImport, reconcileImport } from '@/lib/services/member-import.service'
import { buildTrialBalance } from '@/scripts/reconcile-ledger'
import { assertIsolatedTestDatabase } from '../support/test-db'
import { ensureOwner, OWNER_ID } from '../support/builders'
import { expectInvariantsHold } from '../support/invariants'

const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
const source = `p504-${tag}`
const phoneBase = String(Date.now()).slice(-6)
const phone = (n: number) => `+234709${phoneBase}${String(n).padStart(1, '0')}` // +234 + 10 digits
const phones = [phone(1), phone(2), phone(3)]

const membersCsv = [
  'source_row_id,full_name,email,phone_number,date_of_birth,gender,address,occupation,membership_number,joined_on',
  `m1,Imported One,${tag}-one@example.test,${phones[0]},1980-02-03,MALE,"1 Road, Lagos",Farmer,,2018-01-15`,
  `m2,Imported Two,${tag}-two@example.test,${phones[1]},,,,,,`,
].join('\n')
const balancesCsv = [
  'source_row_id,member_source_row_id,balance_type,amount,as_of,note',
  'b1,m1,WALLET,12000.25,2026-11-30,ledger page 4',
  'b2,m2,WALLET,800,2026-11-30,',
].join('\n')

let importedIds: string[] = []

describe('P5-04 member import', () => {
  beforeAll(async () => {
    assertIsolatedTestDatabase()
    await ensureOwner()
  })

  afterAll(async () => {
    if (importedIds.length) await expectInvariantsHold({ memberIds: importedIds })
    await prisma.$disconnect()
  })

  it('dry run reports totals and writes nothing', async () => {
    const before = await prisma.user.count()
    const plan = await planMemberImport({ sourceSystem: source, membersCsv, balancesCsv })
    expect(plan.canApply).toBe(true)
    expect(plan.members).toMatchObject({ rows: 2, toCreate: 2, alreadyImported: 0, invalid: 0 })
    expect(plan.balances).toMatchObject({ rows: 2, toPost: 2, alreadyImported: 0, invalid: 0 })
    expect(plan.sourceTotals).toEqual({ WALLET: '12800.25' })
    expect(plan.approvalHash).toMatch(/^[0-9a-f]{64}$/)
    expect(await prisma.user.count()).toBe(before)
    expect(await prisma.importedRecord.count({ where: { sourceSystem: source } })).toBe(0)
  })

  it('reports duplicates against the database, staff emails and broken references', async () => {
    const staff = await prisma.user.findUniqueOrThrow({ where: { id: OWNER_ID } })
    const bad = [
      'source_row_id,full_name,email,phone_number',
      `x1,Owner Clash,${staff.email},${phones[2]}`,
      `x2,Fine Member,${tag}-fine@example.test,${phones[2]}`,
    ].join('\n')
    const badBalances = ['source_row_id,member_source_row_id,balance_type,amount,as_of', 'y1,x1,WALLET,5,2026-11-30', 'y2,nobody,WALLET,5,2026-11-30'].join('\n')
    const plan = await planMemberImport({ sourceSystem: `${source}-bad`, membersCsv: bad, balancesCsv: badBalances })
    expect(plan.canApply).toBe(false)
    const codes = plan.issues.map((i) => `${i.file}:${i.line}:${i.code}`)
    expect(codes).toEqual(
      expect.arrayContaining(['members:2:STAFF_EMAIL', 'members:3:DUPLICATE_IN_FILE', 'balances:2:MEMBER_ROW_INVALID', 'balances:3:MEMBER_NOT_FOUND']),
    )
    expect(plan.members.toCreate).toBe(0)
    await expect(
      applyMemberImport({ sourceSystem: `${source}-bad`, membersCsv: bad, balancesCsv: badBalances, approvalHash: plan.approvalHash, ownerId: OWNER_ID }),
    ).rejects.toMatchObject({ code: 'IMPORT_HAS_ERRORS' })
  })

  it('only the OWNER applies, and only the approved files', async () => {
    const plan = await planMemberImport({ sourceSystem: source, membersCsv, balancesCsv })
    const admin = await prisma.user.create({
      data: { email: `${tag}-admin@example.test`, username: `${tag}-admin`, name: 'Import Admin', role: UserRole.ADMIN },
    })
    await expect(
      applyMemberImport({ sourceSystem: source, membersCsv, balancesCsv, approvalHash: plan.approvalHash, ownerId: admin.id }),
    ).rejects.toMatchObject({ code: 'OWNER_REQUIRED' })
    await expect(
      applyMemberImport({ sourceSystem: source, membersCsv: `${membersCsv}\n`, balancesCsv, approvalHash: plan.approvalHash, ownerId: OWNER_ID }),
    ).rejects.toMatchObject({ code: 'APPROVAL_MISMATCH' })
    expect(await prisma.importedRecord.count({ where: { sourceSystem: source } })).toBe(0)
  })

  it('creates approved members without passwords and posts opening balances to the wallet', async () => {
    const plan = await planMemberImport({ sourceSystem: source, membersCsv, balancesCsv })
    const res = await applyMemberImport({ sourceSystem: source, membersCsv, balancesCsv, approvalHash: plan.approvalHash, ownerId: OWNER_ID })
    expect(res).toMatchObject({ membersCreated: 2, balancesPosted: 2 })
    expect(res.reconciliation.matches).toBe(true)
    expect(res.reconciliation.importedTotals).toEqual({ WALLET: '12800.25' })

    const records = await prisma.importedRecord.findMany({ where: { sourceSystem: source, sourceKind: 'MEMBER' }, orderBy: { sourceRowId: 'asc' } })
    importedIds = records.map((r) => r.entityId)
    const one = await prisma.user.findUniqueOrThrow({
      where: { id: records[0].entityId },
      include: { membership: true, userInfo: true },
    })
    expect(one).toMatchObject({ role: UserRole.USER, hasSetPassword: false, passwordHash: null, email: `${tag}-one@example.test` })
    expect(one.membership?.status).toBe(MembershipStatus.APPROVED)
    expect(one.membership?.membershipNumber).toMatch(/^CK-\d{6}$/)
    expect(one.membership?.approvedAt?.toISOString().slice(0, 10)).toBe('2018-01-15')
    expect(one.userInfo?.phoneNumber).toBe(phones[0])

    expect((await getWalletSummary(one.id)).totalBalance.toFixed(2)).toBe('12000.25')
    const entry = await prisma.journalEntry.findUniqueOrThrow({
      where: { idempotencyKey: `opening-balance:${source}:b1` },
      include: { lines: true },
    })
    expect(entry.sourceType).toBe('OPENING_BALANCE')
    expect(entry.postedById).toBe(OWNER_ID)
    expect(entry.effectiveDate.toISOString().slice(0, 10)).toBe('2026-11-30')
    expect(entry.description).toContain('row b1')
    expect(entry.lines.find((l) => l.accountType === LedgerAccountType.OPENING_BALANCE_EQUITY)?.debit.toFixed(2)).toBe('12000.25')
    expect(await prisma.auditEvent.count({ where: { action: 'IMPORT.BATCH_APPLIED', entityId: res.batchId! } })).toBe(1)
    expect((await buildTrialBalance()).balanced).toBe(true)
  })

  it('is idempotent: re-running the same files creates nothing', async () => {
    const plan = await planMemberImport({ sourceSystem: source, membersCsv, balancesCsv })
    expect(plan.members).toMatchObject({ toCreate: 0, alreadyImported: 2 })
    expect(plan.balances).toMatchObject({ toPost: 0, alreadyImported: 2 })
    expect(plan.alreadyImportedTotals).toEqual({ WALLET: '12800.25' })
    const res = await applyMemberImport({ sourceSystem: source, membersCsv, balancesCsv, approvalHash: plan.approvalHash, ownerId: OWNER_ID })
    expect(res).toMatchObject({ batchId: null, membersCreated: 0, balancesPosted: 0 })
    expect(await prisma.importedRecord.count({ where: { sourceSystem: source } })).toBe(4)
  })

  it('a later file can add balances for already-imported members', async () => {
    const more = `${balancesCsv}\nb3,m2,WALLET,200.00,2026-12-01,top-up from paper book`
    const plan = await planMemberImport({ sourceSystem: source, membersCsv, balancesCsv: more })
    expect(plan.canApply).toBe(true)
    expect(plan.balances).toMatchObject({ toPost: 1, alreadyImported: 2 })
    const res = await applyMemberImport({ sourceSystem: source, membersCsv, balancesCsv: more, approvalHash: plan.approvalHash, ownerId: OWNER_ID })
    expect(res.balancesPosted).toBe(1)
    expect((await getWalletSummary(importedIds[1])).totalBalance.toFixed(2)).toBe('1000.00')
  })

  it('reconciliation lists every difference between a file and the ledger', async () => {
    const changed = [
      'source_row_id,member_source_row_id,balance_type,amount,as_of',
      'b1,m1,WALLET,12000.00,2026-11-30', // differs
      'b9,m1,WALLET,1.00,2026-11-30', // never imported
    ].join('\n')
    const rec = await reconcileImport({ sourceSystem: source, balancesCsv: changed })
    expect(rec.matches).toBe(false)
    expect(rec.differences).toEqual(
      expect.arrayContaining([
        { sourceRowId: 'b1', issue: 'AMOUNT_DIFFERS', expected: '12000.00', posted: '12000.25' },
        { sourceRowId: 'b9', issue: 'NOT_IMPORTED', expected: '1.00', posted: null },
        { sourceRowId: 'b2', issue: 'NOT_IN_FILE', expected: null, posted: '800.00' },
        { sourceRowId: 'b3', issue: 'NOT_IN_FILE', expected: null, posted: '200.00' },
      ]),
    )
  })
})
