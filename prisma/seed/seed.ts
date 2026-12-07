/**
 * Safe, non-production seed (P5-04).
 *
 * Creates only configuration and staff — never members, money or credentials:
 * - the OWNER and one ADMIN account (staff are never members, D-15), **without passwords**:
 *   each gets a one-time set-password link printed to the console;
 * - a placeholder receiving bank account for the cooperative (inactive until staff verify a real one);
 * - the default `SocietySetting` values;
 * - example loan term rates for 1–12 months with penalty terms and caps;
 * - an example savings plan with term rates;
 * - one e-ajo group with a slot policy for every slot.
 *
 * Idempotent: re-running it skips what already exists. It refuses a non-local database unless
 * `SEED_ALLOW_REMOTE=1` is set, and always refuses `NODE_ENV=production`.
 *
 * Optional env: `SEED_OWNER_EMAIL`, `SEED_OWNER_NAME`, `SEED_ADMIN_EMAIL`, `SEED_ADMIN_NAME`.
 */
import { prisma } from '@/lib/prisma'
import {
  AdminPermission,
  EAjoDuration,
  EAjoFrequency,
  EAjoStatus,
  PasswordSetupTokenPurpose,
  PenaltyCapType,
  SavingsType,
  UserRole,
} from '@/generated/prisma/enums'
import { Prisma } from '@/generated/prisma/client'
import { DEFAULT_SOCIETY_SETTINGS } from '@/lib/services/society-settings.service'
import { createEAjoSlotPolicies } from '@/lib/services/rate-policy.service'
import { issuePasswordSetupToken } from '@/lib/authz/tokens'
import { lagosToday } from '@/lib/domain/dates'
import { formatSavingsProductRatesDisplay } from '@/lib/domain/rate-policy'

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', 'postgres', 'db'])

function assertSafeTarget() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to seed with NODE_ENV=production.')
  }
  const url = process.env.DATABASE_URL ?? ''
  let host = ''
  try {
    host = new URL(url).hostname
  } catch {
    throw new Error('DATABASE_URL is missing or invalid.')
  }
  if (!LOCAL_HOSTS.has(host) && process.env.SEED_ALLOW_REMOTE !== '1') {
    throw new Error(
      `Refusing to seed the non-local database host "${host}". Set SEED_ALLOW_REMOTE=1 only for a fresh, non-production database.`,
    )
  }
}

async function upsertStaff(params: { email: string; name: string; username: string; role: UserRole }) {
  const email = params.email.trim().toLowerCase()
  const existing = await prisma.user.findUnique({ where: { email } })
  if (existing) {
    if (existing.role !== params.role) {
      throw new Error(`${email} already exists with role ${existing.role}; expected ${params.role}.`)
    }
    return { user: existing, created: false }
  }
  if (params.role === UserRole.OWNER && (await prisma.user.count({ where: { role: UserRole.OWNER } })) > 0) {
    const owner = await prisma.user.findFirstOrThrow({ where: { role: UserRole.OWNER } })
    return { user: owner, created: false }
  }
  const user = await prisma.user.create({
    data: {
      email,
      username: params.username,
      name: params.name,
      role: params.role,
      hasSetPassword: false,
      passwordHash: null,
    },
  })
  return { user, created: true }
}

async function seedStaff() {
  const owner = await upsertStaff({
    email: process.env.SEED_OWNER_EMAIL ?? 'owner@crystalkairos.example',
    name: process.env.SEED_OWNER_NAME ?? 'Society Owner',
    username: 'owner',
    role: UserRole.OWNER,
  })
  const admin = await upsertStaff({
    email: process.env.SEED_ADMIN_EMAIL ?? 'admin@crystalkairos.example',
    name: process.env.SEED_ADMIN_NAME ?? 'Society Admin',
    username: 'admin',
    role: UserRole.ADMIN,
  })

  // The example admin can review receipts and manage products; the owner can change this later.
  const adminGrants = [
    AdminPermission.MEMBERS_READ,
    AdminPermission.TRANSACTIONS_READ,
    AdminPermission.TRANSACTIONS_REVIEW,
    AdminPermission.SAVINGS_MANAGE,
    AdminPermission.SAVINGS_PAYMENTS_REVIEW,
    AdminPermission.EAJO_READ,
    AdminPermission.EAJO_PAYMENTS_REVIEW,
    AdminPermission.LOANS_REVIEW,
  ]
  for (const permission of adminGrants) {
    await prisma.adminPermissionGrant.upsert({
      where: { adminUserId_permission: { adminUserId: admin.user.id, permission } },
      update: {},
      create: { adminUserId: admin.user.id, permission, grantedById: owner.user.id },
    })
  }

  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000'
  for (const { user, created } of [owner, admin]) {
    if (!created || user.hasSetPassword) continue
    const { rawToken } = await issuePasswordSetupToken({
      userId: user.id,
      purpose: PasswordSetupTokenPurpose.SET_PASSWORD,
      createdById: owner.user.id,
    })
    console.log(`   ${user.role} ${user.email}: set a password at ${appUrl}/set-password?token=${rawToken}`)
  }
  return { owner: owner.user, admin: admin.user }
}

async function seedSocietySettings(ownerId: string) {
  for (const [key, value] of Object.entries(DEFAULT_SOCIETY_SETTINGS)) {
    await prisma.societySetting.upsert({
      where: { key },
      update: {},
      create: { key, value: value as Prisma.InputJsonValue, updatedBy: ownerId },
    })
  }
}

async function seedReceivingAccount(ownerId: string) {
  if ((await prisma.societyBankAccount.count()) > 0) return
  // Placeholder only: inactive, so members are never shown it. Staff add and verify the real account
  // under Settings → Society bank account before launch.
  await prisma.societyBankAccount.create({
    data: {
      bankName: 'Example Bank (placeholder)',
      accountNumber: '0000000000',
      accountName: 'Crystal Kairos Cooperative (placeholder)',
      isActive: false,
      createdById: ownerId,
    },
  })
}

async function seedLoanTermRates(ownerId: string) {
  if ((await prisma.loanTermRate.count()) > 0) return
  const effectiveFrom = new Date(`${lagosToday()}T00:00:00.000Z`)
  for (let months = 1; months <= 12; months++) {
    await prisma.loanTermRate.create({
      data: {
        durationMonths: months,
        // Example figures only; the owner sets the real ones (policy-update notice, D-05).
        monthlyInterestPercent: new Prisma.Decimal(months <= 3 ? '5' : months <= 6 ? '4.5' : '4'),
        latePenaltyDailyPercent: new Prisma.Decimal('0.5'),
        penaltyCapType: PenaltyCapType.PERCENT_OF_PRINCIPAL,
        penaltyCapValue: new Prisma.Decimal('10'),
        version: 1,
        effectiveFrom,
        createdById: ownerId,
      },
    })
  }
}

async function seedSavingsProduct(ownerId: string) {
  const title = 'Example Regular Savings'
  if (await prisma.savingsProduct.findFirst({ where: { title } })) return
  const effectiveFrom = new Date(`${lagosToday()}T00:00:00.000Z`)
  const termRates = [3, 6, 9, 12].map((durationMonths) => ({ durationMonths, ratePercent: new Prisma.Decimal(durationMonths) }))
  await prisma.savingsProduct.create({
    data: {
      type: SavingsType.REGULAR,
      title,
      description: 'Save a fixed amount every month for 3 to 12 months. Example plan created by the seed.',
      rates: formatSavingsProductRatesDisplay(termRates),
      icon: 'PiggyBank',
      createdBy: ownerId,
      termRates: {
        create: termRates.map(({ durationMonths, ratePercent }) => ({
          durationMonths,
          ratePercent,
          version: 1,
          isActive: true,
          effectiveFrom,
          createdById: ownerId,
        })),
      },
    },
  })
}

async function seedEAjoGroup(ownerId: string) {
  const title = 'Example E-ajo Group (4 months)'
  if (await prisma.eAjoGroup.findFirst({ where: { title } })) return
  const totalSlots = 4
  await prisma.$transaction(async (tx) => {
    const group = await tx.eAjoGroup.create({
      data: {
        title,
        description: 'Example group created by the seed. Edit or delete it before launch.',
        contributionAmount: new Prisma.Decimal('10000'),
        frequency: EAjoFrequency.MONTHLY,
        duration: EAjoDuration.FOUR_MONTHS,
        durationMonths: totalSlots,
        contributionFrequency: 'MONTHLY',
        totalSlots,
        filledSlots: 0,
        latePenaltyDailyPercent: new Prisma.Decimal('0.5'),
        penaltyCapType: PenaltyCapType.PERCENT_OF_PRINCIPAL,
        penaltyCapValue: new Prisma.Decimal('10'),
        maxMembersPerSlot: 1,
        status: EAjoStatus.PENDING,
        createdBy: ownerId,
      },
    })
    await createEAjoSlotPolicies(tx, {
      groupId: group.id,
      totalSlots,
      // Earlier slots receive the cooperative's advance for longer, so they pay a higher early-slot penalty.
      slotPolicies: [
        { slotNumber: 1, earlySlotPenaltyPercent: 6 },
        { slotNumber: 2, earlySlotPenaltyPercent: 4 },
        { slotNumber: 3, earlySlotPenaltyPercent: 2 },
        { slotNumber: 4, earlySlotPenaltyPercent: 0 },
      ],
      createdById: ownerId,
    })
  })
}

const main = async () => {
  assertSafeTarget()
  console.log('🌱 Seeding safe, non-production data...')
  const { owner } = await seedStaff()
  await seedSocietySettings(owner.id)
  await seedReceivingAccount(owner.id)
  await seedLoanTermRates(owner.id)
  await seedSavingsProduct(owner.id)
  await seedEAjoGroup(owner.id)
  console.log('✅ Seed complete (no members, no money, no passwords).')
}

main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
