/**
 * P5-05 monitoring: a refused unbalanced posting, a Cloudinary failure (mock provider) and
 * repeated receipt rejections each become a visible owner health issue; the owner page/alert are
 * owner-only; staff views of member files are access-logged.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const session = vi.hoisted(() => ({ current: null as null | { user: Record<string, unknown> } }))
vi.mock('@/auth', () => ({ auth: vi.fn(async () => session.current) }))

import { prisma } from '@/lib/prisma'
import { AllocationTargetType, AdminPermission, LedgerAccountType, SubmissionPurpose, UserRole } from '@/generated/prisma/enums'
import { postJournalEntry } from '@/lib/services/ledger.service'
import { uploadStoredFile, authorizeAndResolveStoredFile, type CloudinaryUploaderLike } from '@/lib/storage/cloudinary'
import { deliverStoredFile } from '@/lib/storage/deliver-file'
import { rejectPaymentSubmission } from '@/lib/services/payments.service'
import { getSystemHealth } from '@/lib/services/system-health.service'
import { getSystemHealthAlert, getSystemHealthForOwner } from '@/models/admin/system-health'
import { AuditAction } from '@/lib/services/audit.service'
import { HEALTH_THRESHOLDS } from '@/lib/domain/system-health'
import { assertIsolatedTestDatabase } from '@/tests/support/test-db'
import { OWNER_ID, createMember, createStaff, ensureOwner, newFixture, storedFile, submitReceipt } from '@/tests/support/builders'

const fx = newFixture('p505-health')
const VALID_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])

async function countOps(action: string, since: Date) {
  return prisma.auditEvent.count({ where: { action, createdAt: { gte: since } } })
}

/** Signals are written after the failing call returns (outside its transaction). */
async function waitForOps(action: string, since: Date, atLeast: number) {
  for (let i = 0; i < 50; i++) {
    if ((await countOps(action, since)) >= atLeast) return
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`no ${action} signal recorded`)
}

beforeAll(async () => {
  assertIsolatedTestDatabase()
  await ensureOwner()
})

afterAll(async () => {
  session.current = null
})

describe('system health signals (P5-05)', () => {
  it('a refused unbalanced posting rolls back but is counted as a critical ledger issue', async () => {
    const since = new Date(Date.now() - 1000)
    const before = (await getSystemHealth(new Date(), { includeScheduler: false, checkEnvironment: false })).counts
    await expect(
      prisma.$transaction((tx) =>
        postJournalEntry(tx, {
          sourceType: 'P505_TEST',
          sourceId: fx.prefix,
          idempotencyKey: `${fx.prefix}:unbalanced`,
          description: 'deliberately unbalanced',
          effectiveDate: new Date(),
          lines: [
            { accountType: LedgerAccountType.COOPERATIVE_CASH, debit: 100, credit: 0 },
            { accountType: LedgerAccountType.BANK_CHARGES_EXPENSE, debit: 0, credit: 90 },
          ],
        } as never),
      ),
    ).rejects.toMatchObject({ code: 'UNBALANCED_JOURNAL' })
    await waitForOps(AuditAction.OPS_UNBALANCED_JOURNAL_BLOCKED, since, 1)

    expect(await prisma.journalEntry.count({ where: { idempotencyKey: `${fx.prefix}:unbalanced` } })).toBe(0)
    const signal = await prisma.auditEvent.findFirst({
      where: { action: AuditAction.OPS_UNBALANCED_JOURNAL_BLOCKED, createdAt: { gte: since } },
      orderBy: { createdAt: 'desc' },
    })
    expect(signal?.metadata).toEqual({ code: 'UNBALANCED_JOURNAL', sourceType: 'P505_TEST', lineCount: 2 })

    const after = await getSystemHealth(new Date(), { includeScheduler: false, checkEnvironment: false })
    expect(after.counts.unbalancedJournalAttempts).toBeGreaterThan(before.unbalancedJournalAttempts)
    expect(after.issues.find((i) => i.area === 'ledger')).toMatchObject({ severity: 'critical' })
  })

  it('a Cloudinary upload failure and a failed download are counted as storage errors', async () => {
    const since = new Date(Date.now() - 1000)
    const member = await createMember(fx, 'upload', { bank: false })
    const failingUploader = {
      upload_stream: ((_opts: unknown, cb: (error: unknown, result?: unknown) => void) => ({
        end: () => cb({ message: 'provider said something with member@example.org', http_code: 500 }),
      })) as unknown as CloudinaryUploaderLike['upload_stream'],
    }
    await expect(
      uploadStoredFile(
        { buffer: VALID_PNG, filename: 'r.png', declaredMimeType: 'image/png', purpose: 'receipts', uploadedById: member.id },
        { uploader: failingUploader },
      ),
    ).rejects.toThrow('Unable to upload file')

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 503 }))
    const res = await deliverStoredFile('https://res.cloudinary.example/x.pdf', { contentType: 'application/pdf', filename: 'x.pdf' })
    expect(res.status).toBe(502)
    fetchSpy.mockRestore()

    await waitForOps(AuditAction.OPS_STORAGE_ERROR, since, 2)
    const rows = await prisma.auditEvent.findMany({
      where: { action: AuditAction.OPS_STORAGE_ERROR, createdAt: { gte: since } },
      select: { metadata: true, actorId: true },
    })
    expect(rows.map((r) => r.metadata)).toEqual(
      expect.arrayContaining([
        { operation: 'upload', purpose: 'receipts', stage: 'provider', httpStatus: 500 },
        { operation: 'download', stage: 'provider', httpStatus: 503 },
      ]),
    )
    expect(JSON.stringify(rows)).not.toContain('example.org')
    expect(rows.every((r) => r.actorId === null)).toBe(true)

    const h = await getSystemHealth(new Date(), { includeScheduler: false, checkEnvironment: false })
    expect(h.issues.find((i) => i.area === 'storage')).toBeTruthy()
  })

  it('repeated receipt rejections for one member are flagged', async () => {
    const member = await createMember(fx, 'rejected')
    const reviewer = await createStaff(fx, 'reviewer', [AdminPermission.TRANSACTIONS_REVIEW])
    for (let i = 0; i < HEALTH_THRESHOLDS.rejectionsPerMember; i++) {
      const s = await submitReceipt(fx, {
        memberId: member.id,
        amount: 1000 + i,
        purpose: SubmissionPurpose.WALLET_TOPUP,
        targets: [{ targetType: AllocationTargetType.WALLET, targetId: member.id, requestedAmount: 1000 + i }],
      })
      await rejectPaymentSubmission({ submissionId: s.id, reviewerId: reviewer.id, rejectionReason: 'Receipt is unreadable' })
    }
    const h = await getSystemHealth(new Date(), { includeScheduler: false, checkEnvironment: false })
    expect(h.counts.membersWithRepeatedRejections).toBeGreaterThanOrEqual(1)
    const issue = h.issues.find((i) => i.area === 'payments')
    expect(issue?.message).not.toContain(member.name ?? '')
    expect(issue?.message).not.toContain(member.email)
  })

  it('the health page data and the dashboard alert are for the owner only', async () => {
    const staff = await createStaff(fx, 'admin', [AdminPermission.TRANSACTIONS_REVIEW])
    session.current = { user: { id: staff.id, email: staff.email, name: staff.name, role: UserRole.ADMIN, sessionVersion: 1 } }
    expect((await getSystemHealthForOwner()).success).toBe(false)
    expect((await getSystemHealthAlert()).data).toBeNull()

    const owner = await prisma.user.findUniqueOrThrow({ where: { id: OWNER_ID }, select: { sessionVersion: true } })
    session.current = {
      user: { id: OWNER_ID, email: 'owner@example.test', name: 'Test Owner', role: UserRole.OWNER, sessionVersion: owner.sessionVersion },
    }
    const res = await getSystemHealthForOwner()
    expect(res.success).toBe(true)
    // The ledger signal from the first test is shown on the owner's dashboard alert (not a jobs/email area).
    const alert = await getSystemHealthAlert()
    expect(alert.data?.some((i) => i.area === 'ledger')).toBe(true)
    expect(alert.data?.some((i) => i.area === 'jobs' || i.area === 'email')).toBe(false)
  })

  it('staff views of a member file are access-logged; the member’s own views are not', async () => {
    const member = await createMember(fx, 'file-owner', { bank: false })
    const fileId = await storedFile(fx, member.id)
    await prisma.storedFile.update({ where: { id: fileId }, data: { ownerUserId: member.id } })
    const staff = await createStaff(fx, 'viewer', [AdminPermission.TRANSACTIONS_REVIEW])

    session.current = { user: { id: member.id, email: member.email, name: member.name, role: UserRole.USER, sessionVersion: 1 } }
    await authorizeAndResolveStoredFile(fileId)
    session.current = { user: { id: staff.id, email: staff.email, name: staff.name, role: UserRole.ADMIN, sessionVersion: 1 } }
    await authorizeAndResolveStoredFile(fileId)

    const views = await prisma.auditEvent.findMany({
      where: { action: AuditAction.STAFF_MEMBER_FILE_VIEWED, entityId: fileId },
    })
    expect(views).toHaveLength(1)
    expect(views[0]).toMatchObject({ actorId: staff.id, affectedUserId: member.id, entityType: 'StoredFile' })
    session.current = null
  })
})
