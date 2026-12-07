/**
 * P5-01 property test (guide P5-01, Rev 2): random sequences of receipts (backdated or not), payment
 * reversals, wallet top-ups and applications (member and automatic), penalty recalculation and
 * penalty waivers never produce a negative balance, an unbalanced entry or a status that disagrees
 * with the allocations — every financial invariant is checked after every step. Afterwards the daily
 * job set is run twice for the same date: the second run must change nothing.
 *
 * Reproduce a failure with its seed: `P501_SEEDS=<seed> P501_STEPS=<n> P501_VERBOSE=1 pnpm test:invariants`
 * (`P501_VERBOSE` prints the step log of passing seeds too).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/auth', () => ({ auth: vi.fn(async () => null) }))
vi.mock('@/lib/services/rate-policy.service', async (orig) => (await import('../../support/mocks')).loanRatePolicy(orig as never))
vi.mock('@/lib/services/profile.service', async (orig) => (await import('../../support/mocks')).eligibleProfiles(orig as never))
vi.mock('@/lib/services/society-settings.service', async (orig) => (await import('../../support/mocks')).noLoanFee(orig as never))

import { prisma } from '@/lib/prisma'
import {
  AdminPermission,
  AllocationTargetType,
  PaymentSource,
  PaymentStatus,
  RecoveryObligationType,
} from '@/generated/prisma/enums'
import { AppError } from '@/lib/errors/app-error'
import { lagosToday } from '@/lib/domain/dates'
import { recalculateLateness } from '@/lib/services/lateness.service'
import { applyWallet, getWalletSummary } from '@/lib/services/wallet.service'
import { reversePayment } from '@/lib/services/reversal.service'
import { openCaseIfEligible, waivePenalties } from '@/lib/services/recovery.service'
import { runPenaltiesJob } from '@/lib/jobs/penalties.job'
import { runWalletAutoApplyJob } from '@/lib/jobs/wallet-auto-apply.job'
import { runInterestRecognitionJob } from '@/lib/jobs/interest-recognition.job'
import { runSavingsAccrualJob } from '@/lib/jobs/savings-accrual.job'
import { runSavingsForfeitureJob } from '@/lib/jobs/savings-forfeiture.job'
import { runSavingsMaturityJob } from '@/lib/jobs/maturity.job'
import { checkFinancialInvariants } from '@/lib/invariants/financial-invariants'
import { assertIsolatedTestDatabase } from '../../support/test-db'
import {
  createActiveEAjoGroup,
  createDisbursedLoan,
  createMember,
  createSavingsProduct,
  createStaff,
  dayOffset,
  ensureOwner,
  newFixture,
  openFundedSavings,
  ownerActor,
  payReceipt,
  topUpWallet,
  type Fixture,
} from '../../support/builders'
import { financialFingerprint } from '../../support/invariants'
import type { StaffActor } from '@/lib/authz/guards'

const SEEDS = (process.env.P501_SEEDS ?? '11,2027,90210').split(',').map((s) => Number(s.trim()))
const STEPS = Number(process.env.P501_STEPS ?? 18)

/** Small deterministic PRNG (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    next,
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T,>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)],
  }
}

const fx = newFixture('property')
let productId: string
let staff: { approver: StaffActor; disburser: StaffActor; manager: StaffActor }

interface World {
  member: string
  guarantor: string
  loanId: string
  savingsId: string
  eajoMemberId: string
}

async function buildWorld(f: Fixture): Promise<World> {
  const member = await createMember(f, 'm')
  const guarantor = await createMember(f, 'g')
  const { savingsId } = await openFundedSavings(f, { memberId: member.id, productId, amount: 40000, valueDate: dayOffset(-300) })
  await openFundedSavings(f, { memberId: guarantor.id, productId, amount: 150000, valueDate: dayOffset(-300) })
  const loan = await createDisbursedLoan(f, {
    borrowerId: member.id,
    guarantorId: guarantor.id,
    amount: 60000,
    termMonths: 3,
    disbursedOn: dayOffset(-80),
    approver: staff.approver,
    disburser: staff.disburser,
  })
  const { participantIds } = await createActiveEAjoGroup(f, {
    startDate: dayOffset(-50),
    participants: [{ memberId: member.id, slot: 3, guarantorId: guarantor.id }],
  })
  return { member: member.id, guarantor: guarantor.id, loanId: loan.id, savingsId, eajoMemberId: participantIds[0] }
}

type Op = (w: World, r: ReturnType<typeof rng>) => Promise<string>

const ops: Record<string, Op> = {
  async loanReceipt(w, r) {
    const amount = r.int(1, 30) * 1000
    const valueDate = r.next() < 0.4 ? dayOffset(-r.int(1, 45)) : undefined
    await payReceipt(fx, { memberId: w.member, amount, valueDate, targets: [{ targetType: AllocationTargetType.LOAN, targetId: w.loanId, requestedAmount: amount }] })
    return `loan receipt ₦${amount}${valueDate ? ` value ${valueDate}` : ''}`
  },
  async eajoReceipt(w, r) {
    const open = await prisma.eAjoContributionPeriod.findMany({ where: { eajoMemberId: w.eajoMemberId }, orderBy: { periodNumber: 'asc' } })
    const period = r.pick(open)
    const amount = r.int(1, 12) * 1000
    await payReceipt(fx, {
      memberId: w.member,
      amount,
      targets: [{ targetType: AllocationTargetType.EAJO, targetId: w.eajoMemberId, targetPeriodId: period.id, requestedAmount: amount }],
    })
    return `e-ajo receipt ₦${amount} → period ${period.periodNumber}`
  },
  async savingsReceipt(w, r) {
    const amount = r.int(1, 10) * 500
    await payReceipt(fx, { memberId: w.member, amount, targets: [{ targetType: AllocationTargetType.SAVINGS, targetId: w.savingsId, requestedAmount: amount }] })
    return `savings receipt ₦${amount}`
  },
  async topUp(w, r) {
    const amount = r.int(1, 20) * 500
    await topUpWallet(fx, w.member, amount)
    return `wallet top-up ₦${amount}`
  },
  async walletToTarget(w, r) {
    const available = (await getWalletSummary(w.member)).availableBalance.toNumber()
    if (available <= 0) return 'wallet empty (skipped)'
    const amount = Math.max(1, Math.floor(available * r.next()))
    const target = r.pick([
      { targetType: 'LOAN' as const, targetId: w.loanId },
      { targetType: 'EAJO' as const, targetId: w.eajoMemberId },
      { targetType: 'SAVINGS' as const, targetId: w.savingsId },
    ])
    await applyWallet({ memberId: w.member, mode: 'MEMBER', requestedAmount: amount, targets: [{ ...target, allocatedAmount: amount }], idempotencyKey: `${fx.prefix}-wa-${r.int(0, 1e9)}` })
    return `wallet ₦${amount} → ${target.targetType}`
  },
  async walletAuto(w) {
    await applyWallet({ memberId: w.member, mode: 'AUTO', idempotencyKey: `${fx.prefix}-auto-${Date.now()}-${Math.random()}` })
    return 'wallet auto-apply'
  },
  async reverse(w, r) {
    const candidates = await prisma.payment.findMany({
      where: { memberId: w.member, status: PaymentStatus.CONFIRMED, source: PaymentSource.RECEIPT, confirmedAt: { gte: new Date(Date.now() - 3600_000) } },
      orderBy: { paymentNumber: 'asc' },
    })
    if (candidates.length === 0) return 'nothing to reverse (skipped)'
    const p = r.pick(candidates)
    await reversePayment({ paymentId: p.id, reason: 'Property test reversal', actor: ownerActor() })
    return `reverse ${p.paymentNumber} (₦${p.totalConfirmedAmount.toFixed(2)})`
  },
  async lateness(w) {
    await recalculateLateness({ obligationType: 'LOAN', obligationId: w.loanId })
    await recalculateLateness({ obligationType: 'EAJO', obligationId: w.eajoMemberId })
    return 'recalculate lateness'
  },
  async waive(w, r) {
    const instalments = await prisma.loanInstalment.findMany({ where: { loanId: w.loanId }, orderBy: { instalmentNumber: 'asc' } })
    const owing = instalments.filter((i) => i.penaltyAssessed.minus(i.penaltyPaid).minus(i.penaltyWaived).gt(0))
    if (owing.length === 0) return 'no penalty to waive (skipped)'
    const inst = r.pick(owing)
    const opened = await prisma.$transaction((tx) => openCaseIfEligible(tx, { obligationType: RecoveryObligationType.LOAN_INSTALMENT, obligationId: inst.id }))
    if (!opened.caseId) return `instalment ${inst.instalmentNumber} not eligible for a case (skipped)`
    const due = inst.penaltyAssessed.minus(inst.penaltyPaid).minus(inst.penaltyWaived).toNumber()
    const amount = Math.max(1, Math.floor(due * r.next()))
    await waivePenalties({ caseId: opened.caseId, staff: staff.manager, reason: 'Property test waiver', amount: String(amount), today: lagosToday() })
    return `waive ₦${amount} on instalment ${inst.instalmentNumber}`
  },
}

async function runDailyJobs(memberIds: string[], asOf: string, force = false) {
  void force
  await runInterestRecognitionJob({ asOf, memberIds })
  await runWalletAutoApplyJob({ asOf, memberIds })
  await runPenaltiesJob({ asOf, memberIds })
  await runSavingsForfeitureJob({ asOf, memberIds, notify: async () => {} })
  await runSavingsAccrualJob({ asOf, memberIds, notify: async () => {} })
  await runSavingsMaturityJob({ asOf, memberIds, notify: async () => {} })
}

beforeAll(async () => {
  assertIsolatedTestDatabase()
  await ensureOwner()
  productId = await createSavingsProduct(fx)
  staff = {
    approver: await createStaff(fx, 'approver', [AdminPermission.LOANS_REVIEW, AdminPermission.LOANS_DISBURSE]),
    disburser: await createStaff(fx, 'disburser', [AdminPermission.LOANS_DISBURSE]),
    manager: await createStaff(fx, 'manager', [AdminPermission.RECOVERY_MANAGE, AdminPermission.PENALTY_WAIVE]),
  }
})

afterAll(async () => {
  await prisma.$disconnect()
})

describe('P5-01 property: random money movements keep every invariant', { timeout: 600_000 }, () => {
  for (const seed of SEEDS) {
    it(`seed ${seed}: ${STEPS} random steps, invariants after each, idempotent daily jobs`, async () => {
      const r = rng(seed)
      const w = await buildWorld(fx)
      const scope = { memberIds: [w.member, w.guarantor] }
      const log: string[] = []
      const names = Object.keys(ops)
      for (let step = 1; step <= STEPS; step++) {
        const name = r.pick(names)
        try {
          log.push(`${step}. ${await ops[name](w, r)}`)
        } catch (e) {
          // Business refusals (nothing owed, plan full, insufficient wallet…) are fine; anything else is a bug.
          if (!(e instanceof AppError)) throw new Error(`seed ${seed} step ${step} (${name}) crashed: ${(e as Error).message}\n${log.join('\n')}`)
          log.push(`${step}. ${name} refused: ${e.code}`)
        }
        const result = await checkFinancialInvariants(scope)
        if (!result.passed) {
          throw new Error(
            `seed ${seed}: invariants broken after step ${step}\n${log.join('\n')}\n--- violations ---\n${result.violations.map((v) => `${v.code}: ${v.message}`).join('\n')}`,
          )
        }
      }

      if (process.env.P501_VERBOSE) console.log(`seed ${seed}\n${log.join("\n")}`)
      // The daily job set for today, then again: the second run changes nothing.
      await runDailyJobs(scope.memberIds, lagosToday())
      expect((await checkFinancialInvariants(scope)).violations).toEqual([])
      const before = await financialFingerprint(scope.memberIds)
      await runDailyJobs(scope.memberIds, lagosToday())
      expect(await financialFingerprint(scope.memberIds)).toEqual(before)
    })
  }
})
