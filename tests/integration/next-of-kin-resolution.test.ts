import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Relationship } from '@/generated/prisma/enums'

// Registration has no session.
vi.mock('@/auth', () => ({ auth: vi.fn(async () => null) }))

const ipHolder = { ip: '198.51.100.13' }
vi.mock('@/lib/authz/client-ip', () => ({
  getRequestClientIp: vi.fn(async () => ipHolder.ip),
}))

import { prisma } from '@/lib/prisma'
import { register } from '@/models/auth/query'

/**
 * UF-13: `register` resolves the next of kin's account with the bank (mock resolver: numbers
 * starting with 2 → "Chinedu Okafor", 3 → "Amina Ibrahim") and never stores the browser's name.
 */
const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
const emailPrefix = `uf13-${stamp}`
let seq = 0
const nextEmail = () => `${emailPrefix}-${++seq}@example.test`
const randomIp = () =>
  `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`
const randomPhone = () => `0807${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`
const account = (first: string) => `${first}${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`

const person = () => ({ name: 'Tunde James Rabiu', email: nextEmail(), phoneNumber: randomPhone() })

const kin = (overrides: Record<string, unknown> = {}) => ({
  name: 'Chinedu Okafor',
  phoneNumber: '08033334444',
  relationship: Relationship.SIBLING,
  occupation: 'Engineer',
  address: '12 Marina, Lagos',
  bankCode: '044',
  bankName: 'Typed Bank',
  accountNumber: account('2'),
  accountName: 'Typed By The Browser',
  ...overrides,
})

describe('UF-13 next-of-kin account resolution at registration', () => {
  beforeEach(() => {
    ipHolder.ip = randomIp()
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

  it('stores the bank name and account name returned by the bank, not the browser values', async () => {
    const p = person()
    const k = kin()
    const res = await register(p, null, k)
    expect(res.success).toBe(true)
    const saved = await prisma.nextOfKin.findFirst({ where: { user: { email: p.email } } })
    expect(saved).toMatchObject({
      name: 'Chinedu Okafor',
      bankName: 'Access Bank',
      accountNumber: k.accountNumber,
      accountName: 'Chinedu Okafor',
    })
  })

  it('applies no member name-match rule and accepts a name that shares nothing (warning only)', async () => {
    const p = person()
    const res = await register(p, null, kin({ name: 'Ngozi Eze', accountNumber: account('3') }))
    expect(res.success).toBe(true)
    const saved = await prisma.nextOfKin.findFirst({ where: { user: { email: p.email } } })
    expect(saved?.accountName).toBe('Amina Ibrahim')
  })

  it('creates no next of kin when the step was skipped', async () => {
    const p = person()
    // A skipped step keeps the store's default relationship (UF-02 store).
    const res = await register(p, null, {
      name: '',
      relationship: Relationship.FRIEND,
      phoneNumber: '',
      occupation: '',
      address: '',
      bankCode: '',
      bankName: '',
      accountNumber: '',
      accountName: '',
    })
    expect(res.success).toBe(true)
    const saved = await prisma.nextOfKin.findFirst({ where: { user: { email: p.email } } })
    expect(saved).toBeNull()
  })

  it('refuses a next of kin without a bank account instead of storing "Not Specified"', async () => {
    const p = person()
    const res = await register(p, null, kin({ bankCode: '', accountNumber: '' }))
    expect(res.success).toBe(false)
    expect(res.error).toMatch(/next of kin/i)
    expect(await prisma.user.findUnique({ where: { email: p.email } })).toBeNull()
  })

  it('refuses missing details, an unknown bank and a short account number', async () => {
    const missing = await register(person(), null, kin({ occupation: '' }))
    expect(missing.success).toBe(false)
    const unknownBank = await register(person(), null, kin({ bankCode: 'Access Bank' }))
    expect(unknownBank.success).toBe(false)
    expect(unknownBank.error).toMatch(/valid bank/i)
    const shortNumber = await register(person(), null, kin({ accountNumber: '12345' }))
    expect(shortNumber.success).toBe(false)
    expect(shortNumber.error).toMatch(/10 digits/i)
  })
})
