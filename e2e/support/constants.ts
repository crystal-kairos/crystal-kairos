/**
 * Deterministic test-only credentials and accounts for Playwright E2E tests.
 * Never used in production; `e2e/seed.ts` refuses any non-local or non-"test" database.
 */
export const E2E_PASSWORD = process.env.E2E_TEST_PASSWORD || 'E2eTestPass!2026'
export const E2E_BASE_URL = process.env.E2E_BASE_URL || 'http://localhost:3000'
export const E2E_MOCK_PROVIDERS_URL = `http://127.0.0.1:${process.env.E2E_MOCK_PROVIDERS_PORT || 4010}`
export const E2E_CRON_SECRET =
  process.env.CRON_SECRET || 'test-cron-secret-0123456789abcdef0123456789abcdef'

// Valid Base32 TOTP secrets (32 chars = 20 bytes / 160 bits, RFC 4648 A-Z2-7) for test-only staff accounts.
export const E2E_STAFF = {
  owner: {
    email: 'e2e-owner@example.test',
    name: 'E2E Society Owner',
    username: 'e2e-owner',
    totpSecret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
  },
  admin1: {
    email: 'e2e-admin1@example.test',
    name: 'E2E Operations Admin One',
    username: 'e2e-admin1',
    totpSecret: 'KRUGS4ZANFZSAYJAKRUGS4ZANFZSAYJA',
  },
  admin2: {
    email: 'e2e-admin2@example.test',
    name: 'E2E Operations Admin Two',
    username: 'e2e-admin2',
    totpSecret: 'MFRGGZDFMZTWQ2LKMFRGGZDFMZTWQ2LK',
  },
  adminNoMfa: {
    email: 'e2e-admin-nomfa@example.test',
    name: 'E2E Unenrolled Staff',
    username: 'e2e-admin-nomfa',
  },
  adminLockout: {
    email: 'e2e-admin-lockout@example.test',
    name: 'E2E Lockout Staff',
    username: 'e2e-admin-lockout',
    totpSecret: 'NBSWY3DPFQQHO33SNBSWY3DPFQQHO33S',
  },
  adminNoPerm: {
    email: 'e2e-admin-noperm@example.test',
    name: 'E2E No-Permission Admin',
    username: 'e2e-admin-noperm',
    totpSecret: 'OJSW2ZLOORQWO2LMOJSW2ZLOORQWO2LM',
  },
  adminScoped: {
    email: 'e2e-admin-scoped@example.test',
    name: 'E2E Scoped Admin',
    username: 'e2e-admin-scoped',
    totpSecret: 'PBWGY3DPEHPK3PXQPBWGY3DPEHPK3PXQ',
  },
} as const

export const E2E_MEMBERS = {
  pending: {
    email: 'e2e-pending@example.test',
    name: 'E2E Pending Member',
    username: 'e2e-pending',
    phone: '+2348099900001',
  },
  profile: {
    // Matches Paystack deterministic mock for account numbers starting with "0" -> "Ade Wale"
    email: 'e2e-profile@example.test',
    name: 'Ade Wale',
    username: 'e2e-profile',
    phone: '+2348099900002',
    mockAccountNumber: '0123456789',
  },
  savings: {
    email: 'e2e-savings@example.test',
    name: 'E2E Savings Member',
    username: 'e2e-savings',
    phone: '+2348099900003',
    accountNumber: '4100000003',
  },
  receipt: {
    email: 'e2e-receipt@example.test',
    name: 'E2E Receipt Member',
    username: 'e2e-receipt',
    phone: '+2348099900004',
    accountNumber: '4100000004',
  },
  borrower: {
    email: 'e2e-borrower@example.test',
    name: 'E2E Loan Borrower',
    username: 'e2e-borrower',
    phone: '+2348099900005',
    accountNumber: '4100000005',
  },
  guarantor: {
    email: 'e2e-guarantor@example.test',
    name: 'E2E Loan Guarantor',
    username: 'e2e-guarantor',
    phone: '+2348099900006',
    accountNumber: '4100000006',
  },
  eajoMember: {
    email: 'e2e-eajo-member@example.test',
    name: 'E2E EAjo Participant',
    username: 'e2e-eajo-member',
    phone: '+2348099900007',
    accountNumber: '4100000007',
  },
  eajoGuarantor: {
    email: 'e2e-eajo-guarantor@example.test',
    name: 'E2E EAjo Guarantor',
    username: 'e2e-eajo-guarantor',
    phone: '+2348099900008',
    accountNumber: '4100000008',
  },
  wallet: {
    email: 'e2e-wallet@example.test',
    name: 'E2E Wallet Member',
    username: 'e2e-wallet',
    phone: '+2348099900009',
    accountNumber: '4100000009',
  },
  recoveryDebtor: {
    email: 'e2e-recovery-debtor@example.test',
    name: 'E2E Recovery Debtor',
    username: 'e2e-recovery-debtor',
    phone: '+2348099900010',
    accountNumber: '4100000010',
  },
  recoveryGuarantor: {
    email: 'e2e-recovery-guarantor@example.test',
    name: 'E2E Recovery Guarantor',
    username: 'e2e-recovery-guarantor',
    phone: '+2348099900011',
    accountNumber: '4100000011',
  },
  settlement: {
    // Matches Paystack deterministic mock for account numbers starting with "2" -> "Chinedu Okafor"
    email: 'e2e-settlement@example.test',
    name: 'Chinedu Okafor',
    username: 'e2e-settlement',
    phone: '+2348099900012',
    accountNumber: '2100000012',
    // Payee name matching mock account number starting with "5" -> "Olumide Bakare"
    payeeName: 'Olumide Bakare',
    payeeAccountNumber: '5123456789',
  },
  policyMember: {
    email: 'e2e-policy-member@example.test',
    name: 'E2E Policy Member',
    username: 'e2e-policy-member',
    phone: '+2348099900013',
    accountNumber: '4100000013',
  },
} as const

export const E2E_PRODUCTS = {
  regularSavingsTitle: 'E2E Regular Monthly Savings',
  staggeredSavingsTitle: 'E2E Staggered Flexible Savings',
  eajoGroupTitle: 'E2E Early-Slot Group (4 months)',
} as const
