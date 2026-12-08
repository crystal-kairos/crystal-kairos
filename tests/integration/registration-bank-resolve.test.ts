import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Gender } from '@/generated/prisma/enums'

// The public lookup must work without any session.
vi.mock('@/auth', () => ({ auth: vi.fn(async () => null) }))

// Each test gets its own client IP so per-IP limits never leak between tests or runs.
const ipHolder = { ip: '198.51.100.1' }
vi.mock('@/lib/authz/client-ip', () => ({
  getRequestClientIp: vi.fn(async () => ipHolder.ip),
}))

import { prisma } from '@/lib/prisma'
import { register } from '@/models/auth/query'
import { resolveRegistrationAccountNameAction } from '@/models/auth/registration-bank'
import { REGISTRATION_RESOLVE_LIMITS } from '@/lib/services/registration-bank.service'
import { consumeRateLimit, rateLimitKey } from '@/lib/services/rate-limit.service'
import { subtractYears } from '@/lib/domain/date-of-birth'
import { lagosToday } from '@/lib/domain/dates'

const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
const emailPrefix = `uf02-${stamp}`
let seq = 0
const nextEmail = () => `${emailPrefix}-${++seq}@example.test`
const randomIp = () =>
  `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`
// Mock resolver: numbers starting with 5 resolve to "Olumide Bakare".
const randomAccount = () => `5${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`
const randomPhone = () => `0809${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`

describe('UF-02 registration bank lookup and register', () => {
  beforeEach(() => {
    ipHolder.ip = randomIp()
    delete process.env.MOCK_SESSION_USER
  })

  afterAll(async () => {
    const users = await prisma.user.findMany({
      where: { email: { startsWith: emailPrefix } },
      select: { id: true },
    })
    const ids = users.map((u) => u.id)
    if (ids.length > 0) {
      await prisma.notification.deleteMany({ where: { recipientId: { in: ids } } })
      await prisma.auditEvent.deleteMany({
        where: { OR: [{ actorId: { in: ids } }, { affectedUserId: { in: ids } }] },
      })
      await prisma.privacyConsent.deleteMany({ where: { userId: { in: ids } } })
      await prisma.bankAccount.deleteMany({ where: { userId: { in: ids } } })
      await prisma.nextOfKin.deleteMany({ where: { userId: { in: ids } } })
      await prisma.membership.deleteMany({ where: { userId: { in: ids } } })
      await prisma.userInfo.deleteMany({ where: { userId: { in: ids } } })
      await prisma.user.deleteMany({ where: { id: { in: ids } } })
    }
  })

  it('resolves an account without a session and returns only the account name', async () => {
    const res = await resolveRegistrationAccountNameAction({
      bankCode: '058',
      accountNumber: randomAccount(),
      email: nextEmail(),
    })
    expect(res).toEqual({ success: true, accountName: 'Olumide Bakare' })
  })

  it('accepts only a bank code from the bank list', async () => {
    const byName = await resolveRegistrationAccountNameAction({
      bankCode: 'Guaranty Trust Bank',
      accountNumber: randomAccount(),
      email: nextEmail(),
    })
    expect(byName.success).toBe(false)
    expect(byName.error).toMatch(/valid bank/i)

    const unknown = await resolveRegistrationAccountNameAction({
      bankCode: '999999',
      accountNumber: randomAccount(),
      email: nextEmail(),
    })
    expect(unknown.success).toBe(false)
  })

  it('needs an email and a 10-digit number', async () => {
    const noEmail = await resolveRegistrationAccountNameAction({
      bankCode: '058',
      accountNumber: randomAccount(),
      email: '',
    })
    expect(noEmail.success).toBe(false)
    const shortNumber = await resolveRegistrationAccountNameAction({
      bankCode: '058',
      accountNumber: '12345',
      email: nextEmail(),
    })
    expect(shortNumber.success).toBe(false)
  })

  it('limits lookups per email', async () => {
    const email = nextEmail()
    const { limit } = REGISTRATION_RESOLVE_LIMITS.perEmail
    for (let i = 0; i < limit; i++) {
      ipHolder.ip = randomIp()
      const ok = await resolveRegistrationAccountNameAction({
        bankCode: '058',
        accountNumber: randomAccount(),
        email,
      })
      expect(ok.success).toBe(true)
    }
    ipHolder.ip = randomIp()
    const blocked = await resolveRegistrationAccountNameAction({
      bankCode: '058',
      accountNumber: randomAccount(),
      email,
    })
    expect(blocked.success).toBe(false)
    expect(blocked.code).toBe('RATE_LIMITED')
    expect(blocked.error).toMatch(/too many/i)
  })

  it('limits lookups per IP across emails', async () => {
    const { limit } = REGISTRATION_RESOLVE_LIMITS.perIp
    for (let i = 0; i < limit; i++) {
      const ok = await resolveRegistrationAccountNameAction({
        bankCode: '044',
        accountNumber: randomAccount(),
        email: nextEmail(),
      })
      expect(ok.success).toBe(true)
    }
    const blocked = await resolveRegistrationAccountNameAction({
      bankCode: '044',
      accountNumber: randomAccount(),
      email: nextEmail(),
    })
    expect(blocked.code).toBe('RATE_LIMITED')
  })

  it('starts a new window once the old one has passed and stores no identifier in clear', async () => {
    const rule = { scope: `uf02-test:${stamp}`, limit: 1, windowSeconds: 60 }
    const t0 = new Date('2026-01-01T10:00:00Z')
    expect((await consumeRateLimit(rule, '203.0.113.9', { now: t0 })).allowed).toBe(true)
    const second = await consumeRateLimit(rule, '203.0.113.9', {
      now: new Date(t0.getTime() + 10_000),
    })
    expect(second.allowed).toBe(false)
    expect(second.retryAfterSeconds).toBe(50)
    const later = await consumeRateLimit(rule, '203.0.113.9', {
      now: new Date(t0.getTime() + 61_000),
    })
    expect(later.allowed).toBe(true)

    const row = await prisma.rateLimitCounter.findUnique({
      where: { key: rateLimitKey(rule.scope, '203.0.113.9') },
    })
    expect(row?.key).not.toContain('203.0.113.9')
    await prisma.rateLimitCounter.deleteMany({ where: { key: { startsWith: rule.scope } } })
  })

  it('register resolves the account again and ignores the browser account name', async () => {
    const email = nextEmail()
    const accountNumber = randomAccount()
    const res = await register(
      {
        name: 'Olumide Bakare',
        email,
        phoneNumber: randomPhone(),
        gender: Gender.MALE,
        dateOfBirth: '1990-05-17',
      },
      {
        bankCode: '058',
        bankName: 'Some Other Bank',
        accountNumber,
        accountName: 'Typed By The Browser',
      },
    )
    expect(res.success).toBe(true)
    const user = await prisma.user.findUnique({
      where: { email },
      include: { bankAccounts: true, userInfo: true },
    })
    expect(user!.bankAccounts).toHaveLength(1)
    expect(user!.bankAccounts[0]).toMatchObject({
      bankCode: '058',
      bankName: 'Guaranty Trust Bank',
      accountNumber,
      accountName: 'Olumide Bakare',
      isPrimary: true,
    })
    expect(user!.userInfo!.dateOfBirth!.toISOString().slice(0, 10)).toBe('1990-05-17')
  })

  it('register refuses a bank that is not in the list or an account that cannot be resolved', async () => {
    const unknownBank = await register(
      { name: 'A B', email: nextEmail(), phoneNumber: randomPhone() },
      { bankCode: 'Guaranty Trust Bank', accountNumber: randomAccount(), accountName: 'X' },
    )
    expect(unknownBank.success).toBe(false)
    expect(unknownBank.error).toMatch(/bank details/i)

    const unresolvable = await register(
      { name: 'A B', email: nextEmail(), phoneNumber: randomPhone() },
      { bankCode: '058', accountNumber: '0000000000', accountName: 'X' },
    )
    expect(unresolvable.success).toBe(false)
    expect(await prisma.user.count({ where: { email: { startsWith: emailPrefix }, name: 'A B' } })).toBe(0)
  })

  it('register enforces the date-of-birth age rule on the Lagos calendar', async () => {
    const today = lagosToday()
    const tooYoung = await register({
      name: 'Young Person',
      email: nextEmail(),
      phoneNumber: randomPhone(),
      dateOfBirth: subtractYears(today, 17),
    })
    expect(tooYoung.success).toBe(false)
    expect(tooYoung.error).toMatch(/at least 18/)

    const tooOld = await register({
      name: 'Old Person',
      email: nextEmail(),
      phoneNumber: randomPhone(),
      dateOfBirth: '1900-01-01',
    })
    expect(tooOld.success).toBe(false)

    // An ISO timestamp from an older client (Lagos midnight) keeps its calendar day.
    const email = nextEmail()
    const legacy = await register({
      name: 'Legacy Client',
      email,
      phoneNumber: randomPhone(),
      dateOfBirth: '1980-03-01T23:00:00.000Z',
    })
    expect(legacy.success).toBe(true)
    const info = await prisma.userInfo.findFirst({ where: { user: { email } } })
    expect(info!.dateOfBirth!.toISOString().slice(0, 10)).toBe('1980-03-02')
  })
})
