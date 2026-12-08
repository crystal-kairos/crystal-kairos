/**
 * Typed HTTP client for E2E test-DB lookup helpers hosted by `e2e/support/mock-providers.ts`.
 * Avoids importing Prisma 7 ESM (`import.meta.url`) inside Playwright's CJS test runner and
 * requires zero extra dependencies beyond `@playwright/test`.
 */
import { E2E_MOCK_PROVIDERS_URL } from './constants'

async function callE2EDb<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${E2E_MOCK_PROVIDERS_URL}/__e2e/db`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`E2E DB helper failed (${res.status}): ${text}`)
  }
  const json = (await res.json()) as { data: T }
  return json.data
}

export async function dbGetUserByEmail(email: string) {
  const user = await callE2EDb<{ id: string; email: string; name: string; role: string } | null>({
    op: 'getUserByEmail',
    email,
  })
  if (!user) throw new Error(`Expected user ${email} not found in E2E database.`)
  return user
}

export async function dbGetMfaLastTotpStep(email: string): Promise<number | null> {
  const row = await callE2EDb<{ mfaLastTotpStep: number | null } | null>({
    op: 'getMfaLastTotpStep',
    email,
  })
  return row?.mfaLastTotpStep ?? null
}

export async function dbFindSavingsProductByTitle(title: string) {
  const product = await callE2EDb<{ id: string; type: string } | null>({
    op: 'findSavingsProductByTitle',
    title,
  })
  if (!product) throw new Error(`Expected savings product "${title}" not found in E2E database.`)
  return product
}

export async function dbFindActiveSavingsByUser(userId: string) {
  const savings = await callE2EDb<{ id: string } | null>({
    op: 'findActiveSavingsByUser',
    userId,
  })
  if (!savings) throw new Error(`Expected active savings plan for user ${userId} not found.`)
  return savings
}

export async function dbFindEAjoGroupByTitle(title: string) {
  const group = await callE2EDb<{ id: string; title: string } | null>({
    op: 'findEAjoGroupByTitle',
    title,
  })
  if (!group) throw new Error(`Expected e-ajo group "${title}" not found in E2E database.`)
  return group
}

export async function dbFindRecoveryCaseByBorrower(borrowerId: string) {
  const row = await callE2EDb<{ id: string; status: string } | null>({
    op: 'findRecoveryCaseByBorrower',
    borrowerId,
  })
  if (!row) throw new Error(`Expected recovery case for borrower ${borrowerId} not found.`)
  return row
}

export async function dbUpdateRecoveryNoticeDeadline(caseId: string, date: string) {
  await callE2EDb<{ ok: boolean }>({ op: 'updateRecoveryNoticeDeadline', caseId, date })
}

export async function dbFindSampleAdminEntities() {
  const res = await callE2EDb<{ loanId: string | null; savingsId: string | null; groupId: string | null }>({
    op: 'findSampleAdminEntities',
  })
  if (!res.loanId || !res.savingsId || !res.groupId) {
    throw new Error('Expected seeded loan, savings, and e-ajo group in E2E database.')
  }
  return { loanId: res.loanId, savingsId: res.savingsId, groupId: res.groupId }
}

export async function dbSetAdminPermissions(
  adminUserId: string,
  grantedById: string,
  permissions: string[],
) {
  await callE2EDb<{ ok: boolean }>({
    op: 'setAdminPermissions',
    adminUserId,
    grantedById,
    permissions,
  })
}
