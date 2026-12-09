import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mockSessionHolder: { session: unknown } = { session: null }

vi.mock('@/auth', () => ({
  auth: vi.fn(async () => mockSessionHolder.session),
}))

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}))

vi.mock('@/features/notification', () => ({
  sendAccountEmail: vi.fn(async () => ({ success: true })),
}))

import { prisma } from '@/lib/prisma'
import {
  AdminPermission,
  Gender,
  MembershipStatus,
  UserRole,
} from '@/generated/prisma/enums'
import { createMemberAction } from '@/models/admin/actions'
import { getAllMembers } from '@/models/members/query'
import { GET as exportMembersGet, POST as exportMembersPost } from '@/app/api/admin/members/export/route'
import { AuditAction } from '@/lib/services/audit.service'
import { classifyAuditAction } from '@/lib/domain/audit-classification'
import { UTF8_BOM } from '@/lib/domain/members-export'
import { parseCsvRecords } from '@/lib/import/csv'
import { getSocietySetting } from '@/lib/services/society-settings.service'
import { applyMemberImport, planMemberImport } from '@/lib/services/member-import.service'
import { assertIsolatedTestDatabase } from '../support/test-db'
import { ensureOwner, OWNER_ID } from '../support/builders'

const tag = `uf07_${Date.now().toString(36)}`
const createdUserIds: string[] = []

function signIn(user: {
  id: string
  email: string
  name: string
  role: UserRole
}) {
  mockSessionHolder.session = {
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      sessionVersion: 0,
    },
  }
}

describe('UF-07: Members list, CSV export, new member audit, and legacy membership numbers', () => {
  let owner: { id: string; email: string; name: string; role: UserRole }
  let readOnlyAdmin: { id: string; email: string; name: string; role: UserRole }
  let noPermAdmin: { id: string; email: string; name: string; role: UserRole }

  beforeAll(async () => {
    assertIsolatedTestDatabase()
    await ensureOwner()
    owner = await prisma.user.findUniqueOrThrow({
      where: { id: OWNER_ID },
      select: { id: true, email: true, name: true, role: true },
    })

    readOnlyAdmin = await prisma.user.create({
      data: {
        email: `${tag}-reader@example.test`,
        username: `${tag}-reader`,
        name: 'UF07 Reader Admin',
        role: UserRole.ADMIN,
        mfaEnabled: true,
      },
      select: { id: true, email: true, name: true, role: true },
    })
    await prisma.adminPermissionGrant.create({
      data: {
        adminUserId: readOnlyAdmin.id,
        permission: AdminPermission.MEMBERS_READ,
        grantedById: owner.id,
      },
    })

    noPermAdmin = await prisma.user.create({
      data: {
        email: `${tag}-noperm@example.test`,
        username: `${tag}-noperm`,
        name: 'UF07 NoPerm Admin',
        role: UserRole.ADMIN,
        mfaEnabled: true,
      },
      select: { id: true, email: true, name: true, role: true },
    })
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('defaults showLegacyMembershipNumber society setting to true', async () => {
    const enabled = await getSocietySetting('showLegacyMembershipNumber')
    expect(enabled).toBe(true)
  })

  it('createMemberAction creates member with legacy number, writes MEMBER.CREATED audit, and returns field errors for duplicates', async () => {
    // Admin lacking MEMBERS_CREATE is refused
    signIn(readOnlyAdmin)
    const denied = await createMemberAction({
      name: 'Denied Member',
      email: `${tag}-denied@example.test`,
    })
    expect(denied.success).toBe(false)

    // Owner creates member with trimmed old membership number
    signIn(owner)
    const legacyCode = `OLD-${tag.toUpperCase()}-001`
    const created = await createMemberAction({
      name: '  Amina Bello  ',
      email: `  ${tag}-amina@example.test  `,
      legacyMembershipNumber: `  ${legacyCode}  `,
    })
    expect(created.success).toBe(true)
    if (!created.success) throw new Error('expected createMemberAction success')
    createdUserIds.push(created.data.id)
    expect(created.data.membershipNumber).toMatch(/^CK-\d{6}$/)
    expect(created.data.legacyMembershipNumber).toBe(legacyCode)
    expect(created.data.emailSent).toBe(true)

    const membership = await prisma.membership.findUniqueOrThrow({
      where: { userId: created.data.id },
    })
    expect(membership.legacyMembershipNumber).toBe(legacyCode)

    // Audit event MEMBER.CREATED was written atomically
    const auditEvent = await prisma.auditEvent.findFirst({
      where: {
        action: AuditAction.MEMBER_CREATED,
        entityId: created.data.id,
      },
    })
    expect(auditEvent).not.toBeNull()
    expect(auditEvent?.actorId).toBe(owner.id)
    expect(auditEvent?.affectedUserId).toBe(created.data.id)
    expect(auditEvent?.metadata).toMatchObject({
      membershipNumber: created.data.membershipNumber,
      legacyMembershipNumber: legacyCode,
      source: 'ADMIN_CREATE',
    })

    // Duplicate email (case-insensitive) returns field error on email
    const dupEmail = await createMemberAction({
      name: 'Duplicate Email',
      email: `${tag.toUpperCase()}-AMINA@example.test`,
    })
    expect(dupEmail.success).toBe(false)
    if (!dupEmail.success) {
      expect(dupEmail.fieldErrors?.email?.[0]).toMatch(/already exists/i)
    }

    // Duplicate old membership number (case-insensitive) returns field error on legacyMembershipNumber
    const dupLegacy = await createMemberAction({
      name: 'Duplicate Legacy',
      email: `${tag}-duplegacy@example.test`,
      legacyMembershipNumber: legacyCode.toLowerCase(),
    })
    expect(dupLegacy.success).toBe(false)
    if (!dupLegacy.success) {
      expect(dupLegacy.fieldErrors?.legacyMembershipNumber?.[0]).toMatch(
        /old membership number/i,
      )
    }

    // Multiple members without a legacy number are allowed (partial unique index)
    const noLegacy1 = await createMemberAction({
      name: 'No Legacy One',
      email: `${tag}-noleg1@example.test`,
      legacyMembershipNumber: '   ',
    })
    const noLegacy2 = await createMemberAction({
      name: 'No Legacy Two',
      email: `${tag}-noleg2@example.test`,
    })
    expect(noLegacy1.success).toBe(true)
    expect(noLegacy2.success).toBe(true)
    if (noLegacy1.success) createdUserIds.push(noLegacy1.data.id)
    if (noLegacy2.success) createdUserIds.push(noLegacy2.data.id)
  })

  it('getAllMembers defaults to newest first and matches old membership numbers in search', async () => {
    signIn(readOnlyAdmin)

    const t1 = new Date('2026-01-01T10:00:00.000Z')
    const t2 = new Date('2026-06-01T10:00:00.000Z')
    const t3 = new Date('2026-11-01T10:00:00.000Z')
    const searchGroup = `${tag}-sort`
    const legacyNeedle = `LEG-${tag.toUpperCase()}-99`

    const phoneRun = String(Date.now()).slice(-6)
    const mOld = await prisma.user.create({
      data: {
        name: `${searchGroup} Oldest`,
        email: `${searchGroup}-1@example.test`,
        role: UserRole.USER,
        createdAt: t1,
        userInfo: { create: { gender: Gender.FEMALE, phoneNumber: `+234801${phoneRun}1` } },
        membership: { create: { status: MembershipStatus.APPROVED, legacyMembershipNumber: legacyNeedle } },
      },
    })
    const mMid = await prisma.user.create({
      data: {
        name: `${searchGroup} Middle`,
        email: `${searchGroup}-2@example.test`,
        role: UserRole.USER,
        createdAt: t2,
        userInfo: { create: { gender: Gender.MALE, phoneNumber: `+234801${phoneRun}2` } },
        membership: { create: { status: MembershipStatus.PENDING } },
      },
    })
    const mNew = await prisma.user.create({
      data: {
        name: `${searchGroup} Newest`,
        email: `${searchGroup}-3@example.test`,
        role: UserRole.USER,
        createdAt: t3,
        userInfo: { create: { gender: Gender.FEMALE, phoneNumber: `+234801${phoneRun}3` } },
        membership: { create: { status: MembershipStatus.APPROVED } },
      },
    })
    createdUserIds.push(mOld.id, mMid.id, mNew.id)

    // Default sort (when sortDirection omitted/invalid) is createdAt desc (newest first)
    const defaultSorted = await getAllMembers({
      page: 1,
      pageSize: 10,
      sortField: 'createdAt',
      sortDirection: '' as 'desc',
      search: searchGroup,
    })
    expect(defaultSorted.success).toBe(true)
    expect(defaultSorted.data.map((m) => m.id)).toEqual([mNew.id, mMid.id, mOld.id])

    // Search matches legacyMembershipNumber case-insensitively
    const byLegacy = await getAllMembers({
      page: 1,
      pageSize: 10,
      sortField: 'createdAt',
      sortDirection: 'desc',
      search: legacyNeedle.toLowerCase(),
    })
    expect(byLegacy.success).toBe(true)
    expect(byLegacy.data.map((m) => m.id)).toEqual([mOld.id])
    expect(byLegacy.data[0].membership?.legacyMembershipNumber).toBe(legacyNeedle)
  })

  it('export route requires MEMBERS_READ, exports all filtered pages or selected rows with UTF-8 BOM, omits bank details, and writes READ audit event', async () => {
    const expPrefix = `${tag}-exp`
    const expPhoneRun = String(Date.now()).slice(-6)
    const memberIds: string[] = []
    for (let i = 0; i < 7; i++) {
      const u = await prisma.user.create({
        data: {
          name: `${expPrefix} Member ${String(i).padStart(2, '0')}`,
          email: `${expPrefix}-${i}@example.test`,
          role: UserRole.USER,
          createdAt: new Date(Date.UTC(2026, 5, 1 + i, 12, 0, 0)),
          userInfo: {
            create: {
              gender: i % 2 === 0 ? Gender.FEMALE : Gender.MALE,
              phoneNumber: `+234809${expPhoneRun}${i}`,
            },
          },
          membership: {
            create: {
              status: i < 5 ? MembershipStatus.APPROVED : MembershipStatus.PENDING,
              legacyMembershipNumber: i === 0 ? `OLD-${expPrefix}-0` : null,
            },
          },
          bankAccounts: {
            create: {
              bankName: 'Secret Bank',
              accountNumber: '9876543210',
              accountName: 'Secret Account',
              isPrimary: true,
            },
          },
        },
      })
      memberIds.push(u.id)
      createdUserIds.push(u.id)
    }

    // 1. Unauthenticated -> 401
    mockSessionHolder.session = null
    const unauthRes = await exportMembersGet(
      new NextRequest(`http://localhost:3000/api/admin/members/export?search=${expPrefix}`),
    )
    expect(unauthRes.status).toBe(401)

    // 2. Admin without MEMBERS_READ -> 403
    signIn(noPermAdmin)
    const forbiddenRes = await exportMembersGet(
      new NextRequest(`http://localhost:3000/api/admin/members/export?search=${expPrefix}`),
    )
    expect(forbiddenRes.status).toBe(403)

    // 3. Admin with MEMBERS_READ exports ALL 7 matching rows (across > 1 table page of 5) sorted newest first
    signIn(readOnlyAdmin)
    const allRes = await exportMembersGet(
      new NextRequest(
        `http://localhost:3000/api/admin/members/export?search=${expPrefix}&sortField=createdAt&sortDirection=desc`,
      ),
    )
    expect(allRes.status).toBe(200)
    expect(allRes.headers.get('content-type')).toContain('text/csv')
    expect(allRes.headers.get('content-disposition')).toMatch(/attachment; filename="members-\d{4}-\d{2}-\d{2}\.csv"/)

    const allBytes = new Uint8Array(await allRes.arrayBuffer())
    expect(Array.from(allBytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf])
    const allCsv = new TextDecoder('utf-8', { ignoreBOM: true }).decode(allBytes)
    expect(allCsv.startsWith(UTF8_BOM)).toBe(true)
    // Bank details must never appear in export
    expect(allCsv).not.toContain('9876543210')
    expect(allCsv).not.toContain('Secret Bank')

    const parsedAll = parseCsvRecords(allCsv)
    expect(parsedAll).toHaveLength(8) // header + 7 rows
    expect(parsedAll[0].fields).toEqual([
      'Name',
      'Membership Number',
      'Old Membership Number',
      'Gender',
      'Email',
      'Phone',
      'Status',
      'Date Joined',
    ])
    // Newest first (Member 06 -> Member 00)
    expect(parsedAll[1].fields[0]).toBe(`${expPrefix} Member 06`)
    expect(parsedAll[7].fields[0]).toBe(`${expPrefix} Member 00`)
    expect(parsedAll[7].fields[2]).toBe(`OLD-${expPrefix}-0`)

    // 4. Filtered export (status=APPROVED, sort by name asc)
    const filteredRes = await exportMembersPost(
      new NextRequest('http://localhost:3000/api/admin/members/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          search: expPrefix,
          status: MembershipStatus.APPROVED,
          sortField: 'name',
          sortDirection: 'asc',
        }),
      }),
    )
    expect(filteredRes.status).toBe(200)
    const parsedFiltered = parseCsvRecords(await filteredRes.text())
    expect(parsedFiltered).toHaveLength(6) // header + 5 approved rows
    expect(parsedFiltered[1].fields[0]).toBe(`${expPrefix} Member 00`)
    expect(parsedFiltered[5].fields[0]).toBe(`${expPrefix} Member 04`)

    // 5. Selected-rows export ignores staff IDs and exports only selected members in active sort order
    const selectedRes = await exportMembersPost(
      new NextRequest('http://localhost:3000/api/admin/members/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ids: [memberIds[1], memberIds[4], owner.id],
          sortField: 'name',
          sortDirection: 'desc',
        }),
      }),
    )
    expect(selectedRes.status).toBe(200)
    expect(selectedRes.headers.get('content-disposition')).toMatch(/members-selected-\d{4}-\d{2}-\d{2}\.csv/)
    const parsedSelected = parseCsvRecords(await selectedRes.text())
    expect(parsedSelected).toHaveLength(3) // header + 2 member rows (owner excluded)
    expect(parsedSelected[1].fields[0]).toBe(`${expPrefix} Member 04`)
    expect(parsedSelected[2].fields[0]).toBe(`${expPrefix} Member 01`)

    // 6. Export audit event recorded and classified as READ (not MUTATION)
    const exportAudit = await prisma.auditEvent.findFirst({
      where: {
        actorId: readOnlyAdmin.id,
        action: AuditAction.MEMBERS_EXPORTED,
      },
      orderBy: { createdAt: 'desc' },
    })
    expect(exportAudit).not.toBeNull()
    expect(classifyAuditAction(exportAudit!.action)).toBe('READ')
    expect(exportAudit?.metadata).toMatchObject({
      rowCount: 2,
      scope: 'SELECTED',
      selectedCount: 3,
    })
  })

  it('member import maps legacy_membership_number and rejects existing DB duplicates', async () => {
    const phoneSuffix = String(Date.now()).slice(-6)
    const legacy1 = `IMP-${tag.toUpperCase()}-101`
    const csv1 = [
      'source_row_id,full_name,email,phone_number,legacy_membership_number',
      `r1,Import Legacy One,${tag}-imp1@example.test,+234708${phoneSuffix}1,  ${legacy1}  `,
    ].join('\n')

    const plan1 = await planMemberImport({
      sourceSystem: `uf07-imp-${Date.now().toString(36)}`,
      membersCsv: csv1,
      balancesCsv: null,
    })
    expect(plan1.canApply).toBe(true)

    const applied = await applyMemberImport({
      sourceSystem: plan1.sourceSystem,
      membersCsv: csv1,
      balancesCsv: null,
      approvalHash: plan1.approvalHash,
      ownerId: owner.id,
    })
    expect(applied.membersCreated).toBe(1)

    const importedUser = await prisma.user.findUniqueOrThrow({
      where: { email: `${tag}-imp1@example.test` },
      include: { membership: true },
    })
    expect(importedUser.membership?.legacyMembershipNumber).toBe(legacy1)

    // Second import with same legacy number (different case) must fail dry run
    const csvDup = [
      'source_row_id,full_name,email,phone_number,legacy_membership_number',
      `r2,Import Legacy Clash,${tag}-imp2@example.test,+234708${phoneSuffix}2,${legacy1.toLowerCase()}`,
    ].join('\n')
    const planDup = await planMemberImport({
      sourceSystem: `uf07-imp-dup-${Date.now().toString(36)}`,
      membersCsv: csvDup,
      balancesCsv: null,
    })
    expect(planDup.canApply).toBe(false)
    expect(planDup.issues.some((i) => i.code === 'EXISTING_LEGACY_MEMBERSHIP_NUMBER')).toBe(true)
  })
})
