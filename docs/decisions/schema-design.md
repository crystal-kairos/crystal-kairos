# Consolidated Schema Design & Entity-Relationship Model (PR P2-00)

**Document Reference:** `docs/decisions/schema-design.md`  
**Phase:** Phase 2 — Data Model and Financial Foundations  
**Target Pull Request:** P2-00 (Documentation Only)  
**Specification Baseline:** Revision 2 Implementation Guide (§1, §2, §3.1, §4, Appendices A–C)  

---

## 1. Executive Summary & Architectural Invariants

This design consolidates the complete financial data model for Crystal Kairos before individual implementation PRs alter the schema piecemeal. It replaces the legacy prototype schema (`Transaction`, legacy `EAjo`, `AjoFeeConfig`, `LoanSettings` singleton) with an immutable double-entry ledger, explicit schedule persistence, granular payment allocation, and formal case management.

### Non-Negotiable Data Invariants
1. **Financial Immutability & Referential Integrity:**
   - All relations touching money, obligations, or ledger lines use `onDelete: Restrict`.
   - No financial record may ever `Cascade` delete or `SetNull`.
   - Operational balances are cached views derived transactionally from immutable posted records.
2. **Precision & Types:**
   - All monetary amount columns are explicitly `@db.Decimal(15, 2)`.
   - All interest rates, penalty percentages, and slot penalty rates are explicitly `@db.Decimal(7, 4)`.
   - Never use floating point numbers in financial tables.
3. **Africa/Lagos Calendar Days (`@db.Date`):**
   - Calendar-day fields (`dueDate`, `valueDate`, `paidOn`, `startDate`, `maturityDate`, `effectiveDate`, `penaltyDate`, `accrualDate`, `noticeDeadlineDate`) are strictly stored as `DateTime @db.Date`.
   - UTC timestamps (`DateTime @default(now())`) are used solely for point-in-time instants (`createdAt`, `submittedAt`, `confirmedAt`, `postedAt`).
4. **Idempotency Keys:**
   - Every state-altering financial operation (payment submission, confirmation, allocation, reversal, ledger journal entry, penalty accrual, recovery attempt, wallet withdrawal) has a unique idempotency constraint.
5. **Staff Are Never Members (D-15):**
   - Users with role `OWNER` or `ADMIN` can never hold a `Membership`, savings plan, loan, e-ajo slot, guarantee, or wallet.

---

## 2. Comprehensive Entity-Relationship Diagram (ERD)

```mermaid
erDiagram
    User ||--o| UserInfo : "has"
    User ||--o| Membership : "holds"
    User ||--o{ BankAccount : "registers"
    User ||--o| NextOfKin : "designates"
    User ||--o{ UserSession : "establishes"
    User ||--o{ TrustedDevice : "trusts"
    User ||--o{ LoginAttempt : "logs"
    User ||--o{ PasswordSetupToken : "receives"
    User ||--o{ AdminPermissionGrant : "granted"
    User ||--o{ PrivacyConsent : "consents"
    User ||--o{ StoredFile : "uploads"
    User ||--o{ ProfileChangeRequest : "submits"

    User ||--o{ Savings : "owns"
    User ||--o{ Loan : "borrows"
    User ||--o{ EAjoMember : "participates"
    User ||--o{ GuaranteeRequest : "requests_or_guarantees"
    User ||--o{ PaymentSubmission : "submits"
    User ||--o{ Payment : "confirmed_for"
    User ||--o{ WalletWithdrawal : "withdraws"
    User ||--o{ RecoveryCase : "debtor_in"
    User ||--o| MemberSettlementCase : "settles"

    SocietyBankAccount ||--o{ PaymentSubmission : "receives_into"
    SavingsProduct ||--o{ SavingsProductTermRate : "configures"
    SavingsProduct ||--o{ Savings : "instantiates"

    Savings ||--o{ SavingsPeriod : "schedules"
    Savings ||--o{ SavingsLot : "tracks_principal"
    SavingsLot ||--o{ SavingsInterestAccrual : "accrues_monthly"

    Loan ||--o{ LoanInstalment : "schedules"
    LoanInstalment ||--o{ LoanPenaltyAccrual : "accrues_daily"
    Loan ||--o{ GuaranteeRequest : "backed_by"

    EAjoGroup ||--o{ EAjoSlotPolicy : "configures"
    EAjoGroup ||--o{ EAjoMember : "enrolls"
    EAjoMember ||--o{ EAjoContributionPeriod : "schedules"
    EAjoMember ||--o| EAjoPayout : "entitled_to"
    EAjoContributionPeriod ||--o{ EAjoPenaltyAccrual : "accrues_daily"

    GuaranteeRequest ||--o{ GuaranteeReservation : "reserves"

    PaymentSubmission ||--o{ SubmissionTarget : "targets"
    PaymentSubmission ||--o| Payment : "generates"
    Payment ||--o{ PaymentAllocation : "allocates"

    JournalEntry ||--o{ JournalLine : "contains"
    JournalEntry ||--o| JournalEntry : "reverses"
    PaymentAllocation ||--o| JournalEntry : "posts"
    Disbursement ||--o| JournalEntry : "posts"

    RecoveryCase ||--o{ RecoveryAction : "executes"
    MemberSettlementCase ||--o{ SettlementContactLog : "records"
    MemberSettlementCase ||--o{ SettlementPayee : "distributes_to"
```

---

## 3. Detailed Model Inventory

### 3.1 Domain: Identity, Security & Access Control

#### 3.1.1 `User`
Primary identity entity for members and staff.
- **Fields:**
  - `id`: `String` `@id @default(uuid())`
  - `email`: `String` `@unique`
  - `username`: `String` `@unique @default(uuid())`
  - `name`: `String`
  - `passwordHash`: `String?`
  - `photoUrl`: `String?`
  - `role`: `UserRole` `@default(USER)` (`OWNER`, `ADMIN`, `USER`)
  - `emailVerified`: `DateTime?`
  - `hasSetPassword`: `Boolean` `@default(false)`
  - `sessionVersion`: `Int` `@default(0)`
  - `isActive`: `Boolean` `@default(true)`
  - `deactivationReason`: `UserDeactivationReason?` (`ADMIN_ACTION`, `EXITED`, `DECEASED`, `OTHER`)
  - `deactivatedAt`: `DateTime?`
  - `deactivatedById`: `String?`
  - `lastLoginAt`: `DateTime?`
  - `mfaEnabled`: `Boolean` `@default(false)`
  - `mfaSecret`: `String?` (Encrypted AES-256-GCM)
  - `mfaBackupCodes`: `Json?` (Array of hashed codes)
  - `mfaEnrolledAt`: `DateTime?`
  - `mfaResetAt`: `DateTime?`
  - `mfaLastTotpStep`: `Int?` (last accepted TOTP time step; a code from that step or earlier is rejected — replay protection)
  - `lockedUntil`: `DateTime?`
  - `lockoutCount`: `Int` `@default(0)`
  - `createdAt`: `DateTime @default(now())`
  - `updatedAt`: `DateTime @updatedAt`
- **Relations:**
  - `deactivatedBy`: `User?` (`onDelete: Restrict`)
  - `membership`: `Membership?` (`onDelete: Restrict`)
  - `userInfo`: `UserInfo?` (`onDelete: Restrict`)
  - `bankAccounts`: `BankAccount[]` (`onDelete: Restrict`)
  - `nextOfKin`: `NextOfKin?` (`onDelete: Restrict`)
  - `savings`: `Savings[]` (`onDelete: Restrict`)
  - `loans`: `Loan[]` (`onDelete: Restrict`)
  - `eAjoMembers`: `EAjoMember[]` (`onDelete: Restrict`)
  - `userSessions`: `UserSession[]` (`onDelete: Cascade`)
  - `trustedDevices`: `TrustedDevice[]` (`onDelete: Cascade`, UF-04)
  - `loginAttempts`: `LoginAttempt[]` (`onDelete: Cascade`)
  - `passwordSetupTokens`: `PasswordSetupToken[]` (`onDelete: Cascade`)
  - `adminPermissionGrants`: `AdminPermissionGrant[]` (`onDelete: Restrict`)
  - `privacyConsents`: `PrivacyConsent[]` (`onDelete: Restrict`)
- **Indexes:** `[email]`, `[role, isActive]`, `[lockedUntil]`

#### 3.1.2 `UserSession`
Revocable, idle-timeout-aware session store.
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `userId`: `String`
  - `createdAt`: `DateTime @default(now())`
  - `lastSeenAt`: `DateTime @default(now())`
  - `expiresAt`: `DateTime`
  - `idleExpiresAt`: `DateTime`
  - `userAgentLabel`: `String?`
  - `ipHash`: `String?`
  - `mfaVerifiedAt`: `DateTime?` (set only by the MFA login challenge or MFA enrolment on this session)
  - `stepUpAt`: `DateTime?` (last step-up re-authentication on this session; valid for 10 minutes)
  - `challengeFailures`: `Int` `@default(0)` (failed MFA challenge/step-up attempts; the session is revoked at 5)
  - `revokedAt`: `DateTime?`
- **Relations:** `user`: `User` (`onDelete: Cascade`)
- **Indexes:** `[userId, revokedAt, expiresAt]`, `[expiresAt]`
- **Rule (P1-07):** a session of a user with `mfaEnabled = true` may only use protected pages and actions once `mfaVerifiedAt` is set. Step-up never sets `mfaVerifiedAt`.

#### 3.1.2a `TrustedDevice` (UF-04)
A browser on which a user with MFA chose "don't ask for a code on this device" at the MFA login challenge.
Table `trusted_devices`, migration `20261208134947_uf_04_trusted_devices`.
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `userId`: `String`
  - `tokenHash`: `String @unique` (SHA-256 of the random 32-byte cookie token; the raw token is only in the browser's
    `httpOnly`, `SameSite=Lax`, `Secure` cookie `__Host-ck-trusted-device` — `ck-trusted-device` on plain-http local runs)
  - `label`: `String?` (browser and OS from the user agent, e.g. "Chrome on Windows"; no version numbers)
  - `createdAt`: `DateTime @default(now())`
  - `expiresAt`: `DateTime` (`createdAt` + setting `mfaTrustedDeviceDays`, default 7, capped at 30; the cookie expires then too)
  - `lastUsedAt`: `DateTime?` (last sign-in that skipped the challenge with this device)
  - `revokedAt`: `DateTime?`, `revokedReason`: `String?` (`TrustedDeviceRevokeReason` in `lib/domain/trusted-device.ts`:
    `USER_REVOKED`, `USER_REVOKED_ALL`, `PASSWORD_CHANGED`, `MFA_RESET`, `BACKUP_CODES_REPLACED`, `ALL_SESSIONS_REVOKED`,
    `ACCOUNT_DEACTIVATED`, `ACCOUNT_LOCKED`)
- **Relations:** `user`: `User` (`onDelete: Cascade`)
- **Indexes:** `[userId, revokedAt, expiresAt]`
- **Rules:** at sign-in (`auth.ts`), after the password check, a cookie token matching an active, unexpired row **of the same
  user** creates the `UserSession` with `mfaVerifiedAt` set (audit `AUTH.MFA_SKIPPED_TRUSTED_DEVICE`, `lastUsedAt` updated).
  Step-up never uses it. With `mfaTrustedDeviceDays = 0` no device is created or honoured. Every device of a user is revoked
  (rows kept) on password set/reset, MFA reset, MFA (re-)enrolment (new backup codes), "sign out all sessions", deactivation
  (including a settlement-case freeze) and lockout. Not a status enum: no entry in `state-machines.md`.

#### 3.1.3 `LoginAttempt`
Rate-limiting and credential stuffing audit record.
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `userId`: `String?`
  - `emailHash`: `String`
  - `ipHash`: `String`
  - `succeeded`: `Boolean`
  - `createdAt`: `DateTime @default(now())`
- **Relations:** `user`: `User?` (`onDelete: Cascade`)
- **Indexes:** `[emailHash, createdAt]`, `[ipHash, createdAt]`

#### 3.1.4 `PasswordSetupToken`
Cryptographically secure activation and reset token store.
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `userId`: `String`
  - `tokenHash`: `String @unique`
  - `purpose`: `PasswordSetupTokenPurpose` (`SET_PASSWORD`, `RESET_PASSWORD`)
  - `expiresAt`: `DateTime`
  - `usedAt`: `DateTime?`
  - `requestedIp`: `String?`
  - `createdById`: `String?`
  - `createdAt`: `DateTime @default(now())`
- **Relations:** `user`: `User` (`onDelete: Cascade`), `createdBy`: `User?` (`onDelete: SetNull`)
- **Indexes:** `[userId, purpose, createdAt]`, `[requestedIp, createdAt]`, `[expiresAt]`

#### 3.1.5 `AdminPermissionGrant`
Granular owner-assigned permission matrix for administrators.
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `adminUserId`: `String`
  - `permission`: `AdminPermission` (31 distinct permissions)
  - `grantedById`: `String`
  - `createdAt`: `DateTime @default(now())`
- **Unique Constraint:** `@@unique([adminUserId, permission])`
- **Relations:** `admin`: `User` (`onDelete: Restrict`), `grantedBy`: `User` (`onDelete: Restrict`)

#### 3.1.6 `PrivacyConsent`
Data-protection consent compliance baseline (§1.10, D-21).
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `userId`: `String`
  - `noticeVersion`: `String`
  - `acceptedAt`: `DateTime @default(now())`
  - `ipHash`: `String?`
  - `userAgent`: `String?`
- **Unique Constraint:** `@@unique([userId, noticeVersion])`
- **Relations:** `user`: `User` (`onDelete: Restrict`)

---

### 3.2 Domain: Member Profile & Verification

#### 3.2.1 `Membership`
Formal cooperative membership status and sequencing.
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `userId`: `String @unique`
  - `memberNumber`: `String? @unique` (Format `CK-000001` from PostgreSQL sequence)
  - `legacyMembershipNumber`: `String?` (UF-07: optional trimmed number from pre-app society records; unique case-insensitively where non-null via partial unique index `memberships_legacyMembershipNumber_unique`)
  - `status`: `MembershipStatus` `@default(PENDING)` (`PENDING`, `APPROVED`, `REJECTED`, `EXPIRED`)
  - `interests`: `MembershipInterest[]`
  - `sourceOfIncome`: `String[]`
  - *(P5-04 removed the legacy `tier` column and the `MembershipTier` enum; old values are kept in
    `legacy_archive.membership_tiers`.)*
  - `referralName`: `String?`
  - `referralPhoneNumber`: `String?`
  - `approvedAt`: `DateTime?`
  - `approvedById`: `String?`
  - `rejectionReason`: `String?`
  - `membershipFee`: `Decimal @default(0) @db.Decimal(15, 2)`
  - `renewalFee`: `Decimal @default(0) @db.Decimal(15, 2)` (Unused D-19)
  - `expiryDate`: `DateTime? @db.Date` (Unused D-19)
  - `lastRenewalDate`: `DateTime? @db.Date` (Unused D-19)
  - `createdAt`: `DateTime @default(now())`
  - `updatedAt`: `DateTime @updatedAt`
- **Relations:** `user`: `User` (`onDelete: Restrict`), `approvedBy`: `User?` (`onDelete: Restrict`)
- **Indexes:** `[status]`, `[memberNumber]`, partial unique `(LOWER("legacyMembershipNumber")) WHERE "legacyMembershipNumber" IS NOT NULL`

#### 3.2.2 `UserInfo`
Personal biodata and contact information.
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `userId`: `String @unique`
  - `address`: `String?`
  - `dateOfBirth`: `DateTime? @db.Date`
  - `gender`: `Gender?` (`MALE`, `FEMALE`)
  - `occupation`: `String?`
  - `phoneNumber`: `String? @unique` (E.164 normalised; unique across active members A-22)
  - `createdAt`: `DateTime @default(now())`
  - `updatedAt`: `DateTime @updatedAt`
- **Relations:** `user`: `User` (`onDelete: Restrict`)

#### 3.2.3 `BankAccount`
Member's verified external bank account for receiving payouts and withdrawals.
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `userId`: `String`
  - `bankCode`: `String`
  - `bankName`: `String`
  - `accountNumber`: `String`
  - `accountName`: `String`
  - `isPrimary`: `Boolean @default(false)`
  - `isVerified`: `Boolean @default(false)`
  - `verifiedAt`: `DateTime?`
  - `nameCheckOverrideAt`: `DateTime?` (UF-09, migration `20261209114000_uf_09_bank_name_policy`: set when staff override a `bankNamePolicy` mismatch with a ≥ 10-character reason and step-up; causes live policy checks to accept this account; cleared if a subsequent approved `BANK_DETAILS` change matches naturally)
  - `nameCheckOverrideBy`: `String?` (UF-09: staff user id who recorded the override)
  - `nameCheckOverrideReason`: `String?` (UF-09: written justification ≥ 10 characters; also audited under `BANK.NAME_POLICY_OVERRIDDEN`)
  - `createdAt`: `DateTime @default(now())`
  - `updatedAt`: `DateTime @updatedAt`
- **Unique Constraint:** `@@unique([bankCode, accountNumber])` (Unique across active members; owner override logged A-22)
- **Relations:** `user`: `User` (`onDelete: Restrict`)
- **Indexes:** `[userId, isPrimary]`

#### 3.2.4 `NextOfKin`
Next of kin contact for settlement in the event of death.
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `userId`: `String @unique`
  - `name`: `String`
  - `phoneNumber`: `String`
  - `relationship`: `Relationship`
  - `bankName`: `String?`
  - `accountNumber`: `String?`
  - `accountName`: `String?`
  - `occupation`: `String?`
  - `address`: `String?`
  - `createdAt`: `DateTime @default(now())`
  - `updatedAt`: `DateTime @updatedAt`
- **Relations:** `user`: `User` (`onDelete: Restrict`)
- **Bank account (UF-13):** `bankName`, `accountNumber` and `accountName` come from a bank lookup on the server (bank
  code from the bank list + 10-digit number); the browser's account name is never stored. No column was added: the
  bank code travels in the change request's `proposedValue` (`bankCode`, plus `nameSharesToken`, a warning flag).
  Rows created before UF-13 may hold `'Not Specified'`; screens show it as "Not provided" (`lib/domain/next-of-kin.ts`).

#### 3.2.5 `ProfileChangeRequest`
Audited review queue for sensitive profile amendments (implemented in P3-02B).
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `userId`: `String`
  - `changeType`: `ProfileChangeType` (`BANK_DETAILS`, `PRIMARY_BANK`, `NEXT_OF_KIN`)
  - `previousValue`: `Json?` (snapshot of the active value when submitted)
  - `proposedValue`: `Json` (validated per `changeType` on submission **and** re-validated on approval — see `lib/domain/profile-change.ts`)
  - `status`: `ProfileChangeStatus` (`PENDING`, `APPROVED`, `REJECTED`, `CANCELLED`)
  - `submittedAt`: `DateTime @default(now())`
  - `reviewedById`: `String?`
  - `reviewedAt`: `DateTime?`
  - `rejectionReason`: `String?`
  - `createdAt`: `DateTime @default(now())`, `updatedAt`: `DateTime @updatedAt`
- **Relations:** `user`: `User` (`onDelete: Restrict`), `reviewedBy`: `User?` (`onDelete: Restrict`)
- **Indexes:** `[userId, submittedAt]`, `[userId, changeType, status]`, `[status, submittedAt]`
- **Privacy:** full account numbers inside the JSON snapshots are never sent to list views; `redactChangeValue()` replaces them with `accountNumberMasked`.

---

### 3.3 Domain: Society Configuration & Pricing

#### 3.3.1 `SocietyBankAccount`
Receiving bank account information shown to members for offline bank transfers.
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `bankCode`: `String?`
  - `bankName`: `String`
  - `accountNumber`: `String`
  - `accountName`: `String`
  - `isActive`: `Boolean @default(false)`
  - `createdById`: `String`
  - `createdAt`: `DateTime @default(now())`
  - `updatedAt`: `DateTime @updatedAt`
- **Relations:** `createdBy`: `User` (`onDelete: Restrict`)
- **Indexes:** `[isActive]`

#### 3.3.2 `SocietySetting`
Centralised key-value system configuration store.
- **Fields:**
  - `key`: `String @id`
  - `value`: `Json`
  - `updatedById`: `String?`
  - `updatedAt`: `DateTime @updatedAt`
- **Relations:** `updatedBy`: `User?` (`onDelete: Restrict`)

#### 3.3.3 `LoanTermRate`
Admin-configured loan pricing per term duration (1 to 12 months).
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `durationMonths`: `Int` (1 to 12)
  - `monthlyInterestRatePercent`: `Decimal @db.Decimal(7, 4)`
  - `latePenaltyDailyPercent`: `Decimal @db.Decimal(7, 4)`
  - `penaltyCapType`: `PenaltyCapType` (`PERCENT_OF_PRINCIPAL`, `FIXED_AMOUNT`)
  - `penaltyCapValue`: `Decimal @db.Decimal(15, 2)`
  - `applicationFee`: `Decimal @default(0) @db.Decimal(15, 2)`
  - `version`: `Int @default(1)`
  - `isActive`: `Boolean @default(true)`
  - `createdById`: `String`
  - `createdAt`: `DateTime @default(now())`
- **Unique Constraint:** `@@unique([durationMonths, version])`
- **Relations:** `createdBy`: `User` (`onDelete: Restrict`)

#### 3.3.4 `SavingsProduct`
Product catalogue for Fixed, Regular, and Staggered savings plans.
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `type`: `SavingsType` (`FIXED`, `REGULAR`, `STAGGERED`)
  - `title`: `String`
  - `description`: `String`
  - `rates`: `String @default("Flexible Rates")` (display text regenerated from the active term rates; never typed)
  - `badge`: `String?` (optional; hidden when blank — made nullable in P3-03)
  - `icon`: `String`
  - `isActive`: `Boolean @default(true)`
  - `createdBy`: `String`
  - *P3-03 removed the legacy `interestRate1Month/3Months/6Months/12Months` columns; rates live only in `SavingsProductTermRate` (back-filled by the migration).*
  - `createdAt`: `DateTime @default(now())`
  - `updatedAt`: `DateTime @updatedAt`
- **Relations:** `createdBy`: `User` (`onDelete: Restrict`), `termRates`: `SavingsProductTermRate[]`

#### 3.3.5 `SavingsProductTermRate`
Term-specific interest rates for savings products (1 to 12 months).
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `savingsProductId`: `String`
  - `durationMonths`: `Int` (1 to 12)
  - `termRatePercent`: `Decimal @db.Decimal(7, 4)` (Full-term simple interest)
  - `version`: `Int @default(1)`
  - `isActive`: `Boolean @default(true)`
  - `createdAt`: `DateTime @default(now())`
- **Unique Constraint:** `@@unique([savingsProductId, durationMonths, version])`
- **Relations:** `savingsProduct`: `SavingsProduct` (`onDelete: Restrict`)

#### 3.3.6 `EAjoGroup`
Admin-created collaborative contribution cycle.
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `title`: `String`
  - `description`: `String?`
  - `contributionAmount`: `Decimal @db.Decimal(15, 2)`
  - `frequency`: `EAjoFrequency` (`MONTHLY`)
  - `durationMonths`: `Int` (4, 6, 12)
  - `totalSlots`: `Int` (Equals `durationMonths`)
  - `filledSlots`: `Int @default(0)`
  - `maxMembersPerSlot`: `Int?` (null = unlimited)
  - `latePenaltyDailyPercent`: `Decimal @db.Decimal(7, 4)`
  - `penaltyCapType`: `PenaltyCapType`
  - `penaltyCapValue`: `Decimal @db.Decimal(15, 2)`
  - `status`: `EAjoStatus` (`PENDING`, `ACTIVE`, `COMPLETED`, `CANCELLED`)
  - `startDate`: `DateTime? @db.Date`
  - `endDate`: `DateTime? @db.Date`
  - `createdById`: `String`
  - `createdAt`: `DateTime @default(now())`
  - `updatedAt`: `DateTime @updatedAt`
- **Relations:** `createdBy`: `User` (`onDelete: Restrict`), `slotPolicies`: `EAjoSlotPolicy[]`, `members`: `EAjoMember[]`

#### 3.3.7 `EAjoSlotPolicy`
Slot-specific early collection discount/penalty configuration.
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `groupId`: `String`
  - `slotNumber`: `Int` (1 to `totalSlots`)
  - `earlySlotPenaltyPercent`: `Decimal @db.Decimal(7, 4)`
- **Unique Constraint:** `@@unique([groupId, slotNumber])`
- **Relations:** `group`: `EAjoGroup` (`onDelete: Restrict`)

#### 3.3.8 `PolicyUpdateDraft`
Audited draft communication for admin rate and penalty adjustments (§4.5, D-09, P4-07). Multiple rate changes made before sending accumulate into one open `DRAFT` (serialized via `pg_advisory_xact_lock`). Nothing is ever sent automatically.
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `status`: `PolicyUpdateStatus` (`DRAFT`, `SENT`, `DISCARDED`)
  - `title`: `String`
  - `bodyText`: `String @default("")` (editable plain-text copy used for email `{{message}}` and in-app notifications)
  - `bodyHtml`: `String` (HTML-escaped rendering of `bodyText` for reference/preview)
  - `changes`: `Json` (array of `{ kind, productOrTerm, oldSummary, newSummary, effectiveFrom, recordedAt }`)
  - `templateId`: `String?` (optional `NotificationTemplate` override; defaults to the `policy-update` system template or `POLICY_UPDATE` event assignment)
  - `campaignId`: `String? @unique` (links to the P4-05 `NotificationCampaign` created when sent, enabling per-recipient delivery tracking and retry)
  - `createdById`: `String?`
  - `editedById`: `String?`, `editedAt`: `DateTime?`
  - `sentAt`: `DateTime?`, `sentById`: `String?`, `recipientCount`: `Int?`
  - `discardedAt`: `DateTime?`, `discardedById`: `String?`, `discardReason`: `String?`
  - `createdAt`: `DateTime @default(now())`, `updatedAt`: `DateTime @updatedAt`
- **Indexes:** `@@index([status, updatedAt])`, unique `campaignId`
- **Relations:** `createdBy`, `editedBy`, `sentBy`, `discardedBy` → `User` (`onDelete: SetNull`); `template` → `NotificationTemplate` (`onDelete: SetNull`); `campaign` → `NotificationCampaign` (`onDelete: SetNull`)

---

### 3.4 Domain: Payments, Allocation & Money-Out

#### 3.4.1 `PaymentSubmission`
Member receipt upload record representing an unverified claim of payment.
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `submissionNumber`: `String @unique` (e.g. `SUB-000001`)
  - `memberId`: `String`
  - `receivingBankAccountId`: `String?`
  - `claimedAmount`: `Decimal @db.Decimal(15, 2)`
  - `paidOn`: `DateTime @db.Date` (Claimed Lagos payment date)
  - `bankReference`: `String?`
  - `receiptFileId`: `String`
  - `fileHash`: `String`
  - `narration`: `String?`
  - `status`: `PaymentSubmissionStatus` (`SUBMITTED`, `CONFIRMED`, `REJECTED`, `CANCELLED`)
  - `rejectionReason`: `String?`
  - `resubmissionOfId`: `String?`
  - `submittedAt`: `DateTime @default(now())`
  - `confirmedAt`: `DateTime?`
  - `confirmedById`: `String?`
  - `valueDate`: `DateTime? @db.Date` (Verified bank value date)
- **Relations:**
  - `member`: `User` (`onDelete: Restrict`)
  - `receivingBankAccount`: `SocietyBankAccount?` (`onDelete: Restrict`)
  - `receiptFile`: `StoredFile` (`onDelete: Restrict`)
  - `confirmedBy`: `User?` (`onDelete: Restrict`)
  - `resubmissionOf`: `PaymentSubmission?` (`onDelete: Restrict`)
  - `targets`: `SubmissionTarget[]`
  - `payment`: `Payment?`
- **Indexes:** `[memberId, status]`, `[paidOn]`, `[fileHash]`, `[bankReference]`

#### 3.4.2 `SubmissionTarget`
Member-specified intention for allocating the submitted amount across periods.
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `submissionId`: `String`
  - `targetType`: `AllocationTargetType` (`SAVINGS`, `LOAN`, `EAJO`, `WALLET`, `FEE`)
  - `targetId`: `String`
  - `targetPeriodId`: `String?`
  - `requestedAmount`: `Decimal @db.Decimal(15, 2)`
- **Relations:** `submission`: `PaymentSubmission` (`onDelete: Cascade`)
- **Indexes:** `[submissionId]`, `[targetType, targetId]`

#### 3.4.3 `Payment`
Confirmed bank deposit record verifying actual cash receipt by the cooperative.
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `paymentNumber`: `String @unique` (e.g. `PAY-000001`)
  - `submissionId`: `String? @unique`
  - `memberId`: `String`
  - `totalConfirmedAmount`: `Decimal @db.Decimal(15, 2)`
  - `valueDate`: `DateTime @db.Date` (Authoritative Lagos date for lateness & interest)
  - `status`: `PaymentStatus` (`CONFIRMED`, `REVERSED`)
  - `confirmedAt`: `DateTime @default(now())`
  - `confirmedById`: `String`
  - `reversedAt`: `DateTime?`
  - `reversedById`: `String?`
  - `reversalReason`: `String?`
  - `idempotencyKey`: `String @unique`
- **Relations:**
  - `submission`: `PaymentSubmission?` (`onDelete: Restrict`)
  - `member`: `User` (`onDelete: Restrict`)
  - `confirmedBy`: `User` (`onDelete: Restrict`)
  - `reversedBy`: `User?` (`onDelete: Restrict`)
  - `allocations`: `PaymentAllocation[]`
- **Indexes:** `[memberId, valueDate]`, `[valueDate]`, `[status]`

#### 3.4.4 `PaymentAllocation`
Granular record mapping each confirmed naira to an obligation or wallet credit.
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `paymentId`: `String`
  - `targetType`: `AllocationTargetType` (`SAVINGS`, `LOAN`, `EAJO`, `WALLET`, `FEE`)
  - `targetId`: `String`
  - `periodId`: `String?`
  - `componentType`: `PaymentComponentType` (`PENALTY`, `INTEREST`, `PRINCIPAL`, `CONTRIBUTION`, `WALLET_TOPUP`, `FEE`)
  - `amount`: `Decimal @db.Decimal(15, 2)`
  - `status`: `AllocationStatus` (`ACTIVE`, `REVERSED`)
  - `reversedAt`: `DateTime?`
  - `journalEntryId`: `String?`
  - `createdAt`: `DateTime @default(now())`
- **Relations:**
  - `payment`: `Payment` (`onDelete: Restrict`)
  - `journalEntry`: `JournalEntry?` (`onDelete: Restrict`)
- **Indexes:** `[paymentId]`, `[targetType, targetId, periodId]`, `[status]`

#### 3.4.5 `Disbursement`
Audit and execution record for money paid out of cooperative cash (§1.4, §1.5, §2.11).
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `disbursementNumber`: `String @unique` (e.g. `DSB-000001`)
  - `recipientUserId`: `String`
  - `purpose`: `DisbursementPurpose` (`LOAN_DISBURSEMENT`, `SAVINGS_PAYOUT`, `EAJO_PAYOUT`, `WALLET_WITHDRAWAL`, `MEMBER_SETTLEMENT`)
  - `amount`: `Decimal @db.Decimal(15, 2)`
  - `bankAccountId`: `String`
  - `bankReference`: `String?`
  - `valueDate`: `DateTime @db.Date`
  - `status`: `DisbursementStatus` (`REQUESTED`, `APPROVED`, `PAID`, `FAILED`, `CANCELLED`)
  - `requestedById`: `String`
  - `approvedById`: `String?`
  - `disbursedById`: `String?`
  - `disbursedAt`: `DateTime?`
  - `rejectionReason`: `String?`
  - `journalEntryId`: `String?`
  - `idempotencyKey`: `String @unique`
  - `createdAt`: `DateTime @default(now())`
- **Relations:**
  - `recipient`: `User` (`onDelete: Restrict`)
  - `bankAccount`: `BankAccount` (`onDelete: Restrict`)
  - `requestedBy`: `User` (`onDelete: Restrict`)
  - `approvedBy`: `User?` (`onDelete: Restrict`)
  - `disbursedBy`: `User?` (`onDelete: Restrict`)
  - `journalEntry`: `JournalEntry?` (`onDelete: Restrict`)
- **Indexes:** `[recipientUserId, status]`, `[valueDate]`

#### 3.4.6 `FeeAssessment`
Application and administrative fee obligations (§1.9).
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `memberId`: `String`
  - `feeType`: `FeeType` (`LOAN_APPLICATION`, `MEMBERSHIP`)
  - `targetId`: `String` (e.g. loan application ID)
  - `amount`: `Decimal @db.Decimal(15, 2)`
  - `status`: `FeeStatus` (`PENDING`, `PAID`, `WAIVED`)
  - `paymentAllocationId`: `String?`
  - `assessedAt`: `DateTime @default(now())`
- **Relations:**
  - `member`: `User` (`onDelete: Restrict`)
  - `allocation`: `PaymentAllocation?` (`onDelete: Restrict`)
- **Indexes:** `[memberId, status]`, `[feeType, targetId]`

#### 3.4.7 `UnidentifiedDeposit` (as implemented in P3-10)
A bank credit with no matching receipt (§1.2, D-20, A-20). Recording it posts Dr `COOPERATIVE_CASH` / Cr `SUSPENSE_UNIDENTIFIED` once; it leaves suspense exactly once.
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `depositNumber`: `String @unique` (`UDP-000001`, `lockSequence(tx, 'UDP')`)
  - `amount`: `Decimal @db.Decimal(15, 2)` (CHECK `amount > 0`)
  - `valueDate`: `DateTime @db.Date` (date on the statement; the member's payment is valued on it)
  - `bankReference`: `String`, `narration`: `String?`, `senderName`: `String?`
  - `evidenceFileId`: `String` (statement extract, `StoredFile` bound as `UNIDENTIFIED_DEPOSIT`)
  - `status`: `UnidentifiedDepositStatus` (`UNMATCHED`, `ASSIGNED`, `MATCHED`, `REFUNDED`)
  - `recordedById`, `recordedAt`, `recordReason`
  - `depositJournalEntryId`: `String? @unique` (key `suspense-deposit:{id}`)
  - `resolvedById`, `resolvedAt`, `resolutionReason` (every exit needs a reason)
  - `memberId`: `String?`, `paymentId`: `String? @unique` (the `SUSPENSE_MATCH` payment), `matchedSubmissionId`: `String? @unique`
  - Refund (OQ-28): `refundRecipientName`, `refundBankName`, `refundAccountNumber`, `refundBankReference`, `refundValueDate` (`@db.Date`), `refundEvidenceFileId`, `refundJournalEntryId` (`@unique`, key `suspense-refund:{id}`)
  - `idempotencyKey`: `String @unique`, `updatedAt`
- **Relations:** `recordedBy`, `resolvedBy?`, `member?` → `User`; `payment?` → `Payment`; `matchedSubmission?` → `PaymentSubmission` (all `onDelete: Restrict`)
- **Indexes:** `[status, valueDate]`, `[memberId]`, `[bankReference]`
- No `societyBankAccountId`: the ledger has one `COOPERATIVE_CASH` account (OQ-29).

#### 3.4.8 `BankReconciliation` and `BankReconciliationItem` (as implemented in P3-10)
One statement reconciliation per date against the ledger `COOPERATIVE_CASH` balance.
- **`BankReconciliation` fields:** `id`; `periodStart` / `asOfDate` (`@db.Date`, `asOfDate @unique`); `statementBalance`, `ledgerBalance` (ledger cash at `asOfDate` when last saved/closed), `difference` (= ledger − statement), all `Decimal(15, 2)`; `status`: `BankReconciliationStatus` (`OPEN`, `RECONCILED`, `DISCREPANCY`); `notes?`; `differenceExplanation?`; `createdById`, `createdAt`; `closedById?`, `closedAt?`; `updatedAt`.
- **`BankReconciliationItem`** ("matched on statement" tick): `reconciliationId`, `journalEntryId` (a cash journal entry of the period), `matchedById`, `matchedAt`; `@@unique([reconciliationId, journalEntryId])`, index `[journalEntryId]`.
- **Relations:** `createdBy`, `closedBy?`, `matchedBy` → `User`; items → `BankReconciliation`, `JournalEntry` (all `onDelete: Restrict`).

#### 3.4.9 `BankStatementPosting` (as implemented in P3-10B, OQ-30)
A bank charge or bank interest seen on the statement but not in the ledger. Staff draft it; it is posted only after the OWNER approves.
- **Fields:** `id`; `postingNumber` (`@unique`, `BSP-000001`, `lockSequence(tx, 'BSP')`); `kind`: `BankStatementPostingKind` (`BANK_CHARGE`, `BANK_INTEREST`); `amount` (`Decimal(15, 2)`, CHECK `> 0`); `valueDate` (`@db.Date`, the statement date and the entry's effective date); `statementNarration`; `bankReference?`; `evidenceFileId` (statement extract, bound as `BANK_STATEMENT_POSTING`); `reason`; `status`: `BankStatementPostingStatus` (`PENDING_APPROVAL`, `POSTED`, `REJECTED`, `CANCELLED`, `REVERSED`); `requestedById`, `requestedAt`; `decidedById?`, `decidedAt?`, `decisionNote?`; `journalEntryId?` (`@unique`, key `bank-statement-posting:{id}`); `reversedById?`, `reversedAt?`, `reversalReason?`, `reversalJournalEntryId?` (`@unique`, key `bank-statement-posting-reversal:{id}`); `idempotencyKey` (`@unique`); `updatedAt`.
- **Indexes:** `[status, requestedAt]`, `[valueDate]`.
- **Relations:** `requestedBy`, `decidedBy?`, `reversedBy?` → `User` (`onDelete: Restrict`). The journal entry ids are plain columns (like `UnidentifiedDeposit.depositJournalEntryId`).
- **Ledger accounts added to `LedgerAccountType`:** `BANK_CHARGES_EXPENSE` (expense; Dr on a charge, Cr `COOPERATIVE_CASH`) and `BANK_INTEREST_INCOME` (income; Dr `COOPERATIVE_CASH` on interest). Journal `sourceType` is the kind (`BANK_CHARGE` / `BANK_INTEREST`), `sourceId` the posting id; the non-cash line carries `accountRefType = 'BANK_STATEMENT_POSTING'`.

---

### 3.5 Domain: Double-Entry Financial Ledger

#### 3.5.1 `JournalEntry`
Immutable header for balanced double-entry accounting records (§2.12).
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `sourceType`: `String` (e.g. `PAYMENT`, `DISBURSEMENT`, `RECOVERY`, `ACCRUAL`)
  - `sourceId`: `String`
  - `idempotencyKey`: `String @unique`
  - `description`: `String`
  - `effectiveDate`: `DateTime @db.Date` (Lagos value date)
  - `postedAt`: `DateTime @default(now())`
  - `postedById`: `String?` (null for automated background jobs)
  - `reversalOfId`: `String? @unique`
  - `reason`: `String?`
  - `createdAt`: `DateTime @default(now())`
- **Relations:**
  - `postedBy`: `User?` (`onDelete: Restrict`)
  - `reversalOf`: `JournalEntry?` (`relation("JournalReversal", fields: [reversalOfId], references: [id], onDelete: Restrict)`)
  - `reversedBy`: `JournalEntry?` (`relation("JournalReversal")`)
  - `lines`: `JournalLine[]`
- **Indexes:** `[sourceType, sourceId]`, `[effectiveDate]`, `[postedAt]`

#### 3.5.2 `JournalLine`
Debits and credits belonging to a posted journal entry.
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `journalEntryId`: `String`
  - `accountType`: `LedgerAccountType` (22 accounts in §2.12, plus `BANK_CHARGES_EXPENSE` and `BANK_INTEREST_INCOME` from P3-10B)
  - `memberId`: `String?` (For sub-ledger member balances)
  - `accountRefType`: `String?` (`SAVINGS`, `LOAN`, `EAJO_MEMBER`, `WALLET`, etc.)
  - `accountRefId`: `String?`
  - `currency`: `String @default("NGN")`
  - `debit`: `Decimal @default(0) @db.Decimal(15, 2)`
  - `credit`: `Decimal @default(0) @db.Decimal(15, 2)`
  - `createdAt`: `DateTime @default(now())`
- **Relations:**
  - `journalEntry`: `JournalEntry` (`onDelete: Restrict`)
  - `member`: `User?` (`onDelete: Restrict`)
- **Indexes:** `[accountType, accountRefId]`, `[memberId, accountType]`, `[journalEntryId]`

#### 3.5.3 `WalletWithdrawal`
Member-initiated wallet cash-out request acting as an active balance hold (§2.11, P3-08). `REQUESTED`
and `APPROVED` rows are subtracted from the ledger wallet balance to give `availableWallet`
(`getWalletHolds`). The service is `lib/services/withdrawal.service.ts`.
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `withdrawalNumber`: `String @unique` (`WTH-000001`, serialised by `lockSequence(tx, 'WTH')`)
  - `memberId`: `String`
  - `amount`: `Decimal @db.Decimal(15, 2)` — `CHECK (amount > 0)`
  - `bankAccountId`: `String` → `BankAccount` (the verified account chosen at request time)
  - `bankName`, `accountNumber`, `accountName`: `String`; `bankCode`: `String?` — **snapshot** of the payout account at request time (P3-08); the transfer goes here even if the member later changes bank details. Existing rows were back-filled from `bank_accounts`.
  - `status`: `WalletWithdrawalStatus` (`REQUESTED`, `APPROVED`, `PAID`, `REJECTED`, `CANCELLED`, `FAILED`)
  - `requestedAt`: `DateTime @default(now())`
  - `approvedById`, `approvedAt`: approver (`WALLET_WITHDRAWALS_REVIEW`)
  - `rejectionReason`, `rejectedById`, `rejectedAt`: staff rejection (from `REQUESTED` or `APPROVED`)
  - `cancelledAt`: member cancellation (from `REQUESTED` only)
  - `failureReason`, `failedById`, `failedAt`: transfer of an `APPROVED` withdrawal failed
  - `paidById`, `paidAt`, `valueDate` (`@db.Date`), `bankReference`, `evidenceFileId` (`StoredFile.id`), `journalEntryId`: the recorded transfer — `CHECK` `chk_wallet_withdrawals_paid_evidence`: a `PAID` row has all four of `valueDate`, `bankReference`, `evidenceFileId`, `journalEntryId`
  - `disbursementId`: `String? @unique` → `Disbursement` (purpose `WALLET_WITHDRAWAL`, created `APPROVED` on approval, `PAID`/`CANCELLED`/`FAILED` with the withdrawal)
  - `idempotencyKey`: `String @unique` (member requests: `wallet-withdrawal-request:{memberId}:{browser key}`)
  - `updatedAt`: `DateTime @default(now()) @updatedAt`
- **Relations:**
  - `member`, `bankAccount`, `approvedBy`, `rejectedBy`, `failedBy`, `paidBy` (`User`/`BankAccount`, all `onDelete: Restrict`)
  - `disbursement`: `Disbursement?` (`onDelete: Restrict`)
- **Indexes:** `[memberId, status]`, `[status, requestedAt]` (admin queue)
- **Journal:** only the paid step posts — `postWalletWithdrawal`, key `wallet-withdrawal-paid:{id}`: Dr `MEMBER_WALLET_LIABILITY` (member) / Cr `COOPERATIVE_CASH`.

---

### 3.6 Domain: Savings Architecture

#### 3.6.1 `Savings` (as implemented in P3-03)
Member's subscription to a savings plan and term. Created `PENDING` without admin approval and without schedule, start or maturity date (D-08).
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `userId`: `String`
  - `productId`: `String?`
  - `savingsType`: `SavingsType` (`FIXED`, `REGULAR`, `STAGGERED`)
  - `targetAmount`: `Decimal? @db.Decimal(15, 2)` (FIXED: target; REGULAR: amount per period; STAGGERED: null) — `CHECK (> 0)`
  - `frequency`: `SavingsFrequency` (`DAILY`/`WEEKLY`/`MONTHLY` for REGULAR; `ONCE` otherwise)
  - `durationMonths`: `Int` — `CHECK (1..12)`; replaces the removed `SavingsMaturity` enum (D-22)
  - `ratePercentSnapshot`: `Decimal @db.Decimal(7, 4)` (full-term simple rate snapshotted at subscription, D-09) — `CHECK (0..100)`
  - `rateVersionSnapshot`: `Int` (the `SavingsProductTermRate.version` used)
  - `interestMethod`: `String @default("SIMPLE_HELD_TERM_FRACTION")`
  - `currentBalance`: `Decimal(15,2)` (confirmed principal of non-voided lots; cache maintained by `savings.service`) — `CHECK (>= 0)`
  - `totalDeposited`: `Decimal(15,2)` — `CHECK (>= 0)`
  - `status`: `SavingsStatus` (`PENDING`, `ACTIVE`, `MATURED`, `WITHDRAWAL_PENDING`, `WITHDRAWN`, `CANCELLED`)
  - `startDate`: `DateTime? @db.Date` (value date of the first confirmed deposit)
  - `maturityDate`: `DateTime? @db.Date` (`addMonthsClamped(startDate, durationMonths)`)
  - `maturedAt`, `cancelledAt`, `withdrawnAt`, `withdrawalRequestedAt`: `DateTime?`
  - `cancellationReason`: `String?`
  - `withdrawalKind`: `SavingsWithdrawalKind?` (`MATURITY`, `EARLY`, `RECOVERY`, `SETTLEMENT`)
  - `withdrawalPrincipal`, `withdrawalInterest`: `Decimal(15,2)?` (amounts frozen at request) — `CHECK (>= 0)`
  - `withdrawalDisbursementId`: `String? @unique` → `Disbursement` (`onDelete: Restrict`)
  - `createdAt`, `updatedAt`
- **Removed in P3-03:** `maturity`, `interestRate`, `ratePercent`, `savingsProductTermRateVersion`, `interestCalculationMethod`, `accruedInterest` (now derived from `SavingsInterestAccrual`), `expectedMaturityAmount`, `earlyWithdrawal`, `approvedAt`, `approvedBy`, `rejectionReason`, `isAnonymousRequest`, `bankName`, `accountNumber`, `accountName` (the payout account is the member's primary `BankAccount`, snapshotted on the `Disbursement`). Status values `APPROVED`, `REJECTED`, `EARLY_WITHDRAWAL` were mapped to `PENDING`, `CANCELLED`, `WITHDRAWN`+`EARLY`.
- **Relations:** `user`, `product`, `periods: SavingsPeriod[]`, `lots: SavingsLot[]`, `withdrawalDisbursement` (all `Restrict`).
- **Indexes:** `[userId]`, `[status]`, `[productId]`, `[status, maturityDate]`

#### 3.6.2 `SavingsPeriod`
Persisted regular-savings period (§1.3, §2.6). Only REGULAR plans have periods; FIXED and STAGGERED plans are tracked by lots only.
- **Fields:** `id`, `savingsId`, `periodNumber`, `dueDate @db.Date`, `amountDue Decimal(15,2)`, `amountPaid Decimal(15,2)`, `status PaymentPeriodStatus`, `interestForfeited Boolean`, `createdAt`, `updatedAt` (unchanged from P2-03).
- **Due dates:** monthly `addMonthsClamped(start, i−1)`; weekly/daily `start + 7(i−1)` / `start + (i−1)` days while strictly before maturity.
- **Status** is derived (`refreshSavingsPeriodStatus`): `COMPLETED` > `IN_REVIEW` > `OVERDUE` > `REJECTED` > `ONGOING` > `PENDING`; `WAIVED` is never touched.
- **`interestForfeited`** is recomputed from value dates and the review shield (`recalculateSavingsPeriodForfeiture`); a value-date correction can clear it.
- **Unique Constraint:** `@@unique([savingsId, periodNumber])`; **Index:** `[status, dueDate]`
- **Relations:** `savings` (`Restrict`), `lots: SavingsLot[]`

#### 3.6.3 `SavingsLot`
Immutable principal lot, one per confirmed savings principal allocation (§2.5).
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `savingsId`: `String`
  - `allocationId`: `String @unique` → `PaymentAllocation` (`Restrict`)
  - `principal`: `Decimal @db.Decimal(15, 2)` — `CHECK (> 0)`
  - `valueDate`: `DateTime @db.Date` (the payment's value date)
  - `savingsPeriodId`: `String?` → `SavingsPeriod` (`Restrict`; REGULAR only)
  - `interestBearing`: `Boolean @default(true)`
  - `forfeitedAt`: `DateTime?`, `forfeitReason`: `String?` (`PERIOD_LATE`, `EARLY_WITHDRAWAL`, `VOIDED`)
  - `voidedAt`: `DateTime?` (payment reversal)
  - `createdAt`
- **Indexes:** `[savingsId]`, `[savingsPeriodId]`

#### 3.6.4 `SavingsInterestAccrual`
Monthly linear accrual per lot (§2.5, D-17, A-07); each row has its own balanced journal entry (`SAVINGS_INTEREST_EXPENSE` Dr / `SAVINGS_INTEREST_PAYABLE` Cr, key `savings-accrual:{lotId}:{date}`).
- **Fields:**
  - `id`, `lotId` → `SavingsLot` (`Restrict`)
  - `accrualDate`: `DateTime @db.Date` (last Lagos day of a month, or the maturity date)
  - `postingSeq`: `Int @default(0)` — `CHECK (>= 0)`; 0 for the first posting, n for the n-th re-posting of the same date
  - `amount`: `Decimal @db.Decimal(15, 2)` — `CHECK (> 0)`
  - `journalEntryId`: `String?` → `JournalEntry` (`Restrict`)
  - `reversedAt`: `DateTime?`, `reversalReason`: `String?` (forfeiture, early withdrawal, payment reversal — the journal entry is reversed, never edited)
  - `createdAt`
- **Unique Constraint:** `@@unique([lotId, accrualDate, postingSeq])`. At most one **active** (non-reversed) row per lot and date is enforced by `accrueSavingsPlanInterest` under the member lock. When a forfeiture is cleared, the reversed dates are re-posted immediately with the next `postingSeq`, **back-dated** (journal `effectiveDate` = the original accrual date; owner decision on OQ-12, migration `20261117100000`).

---

### 3.7 Domain: Lending & Guarantee Architecture

#### 3.7.1 `Loan`
Credit obligation, schedule anchor, and snapshotted pricing terms (§1.4, §2.1, §2.9).
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `loanNumber`: `String @unique` (e.g. `LN-000001`)
  - `borrowerId`: `String`
  - `durationMonths`: `Int` (1 to 12)
  - `requestedAmount`: `Decimal @db.Decimal(15, 2)`
  - `approvedAmount`: `Decimal? @db.Decimal(15, 2)`
  - `monthlyInterestRatePercent`: `Decimal @db.Decimal(7, 4)`
  - `interestCalculationMethod`: `String @default("FLAT_MONTHLY_ON_ORIGINAL_PRINCIPAL")`
  - `latePenaltyDailyPercent`: `Decimal @db.Decimal(7, 4)`
  - `penaltyCapType`: `PenaltyCapType` (`PERCENT_OF_PRINCIPAL`, `FIXED_AMOUNT`)
  - `penaltyCapValue`: `Decimal @db.Decimal(15, 2)`
  - `penaltiesAssessedNet`: `Decimal @default(0) @db.Decimal(15, 2)`
  - `purpose`: `String`
  - `status`: `LoanStatus` (`PENDING`, `APPROVED`, `AWAITING_RECONSENT`, `ACCEPTED`, `ACTIVE`, `OVERDUE`, `COMPLETED`, `DEFAULTED`, `REJECTED`, `CANCELLED`)
  - `requestedAt`: `DateTime @default(now())`
  - `approvedAt`: `DateTime?`
  - `approvedById`: `String?`
  - `borrowerAcceptedAt`: `DateTime?`
  - `borrowerAgreementFileId`: `String?`
  - `disbursedAt`: `DateTime?`
  - `disbursedById`: `String?`
  - `disbursementValueDate`: `DateTime? @db.Date` (Schedule anchor date)
  - `rejectionReason`: `String?`
  - `applicationFee`: `Decimal @default(0) @db.Decimal(15, 2)`
  - `applicationFeePaid`: `Boolean @default(false)`
  - `createdAt`: `DateTime @default(now())`
  - `updatedAt`: `DateTime @updatedAt`
- **Relations:**
  - `borrower`: `User` (`onDelete: Restrict`)
  - `approvedBy`: `User?` (`onDelete: Restrict`)
  - `disbursedBy`: `User?` (`onDelete: Restrict`)
  - `agreementFile`: `StoredFile?` (`onDelete: Restrict`)
  - `instalments`: `LoanInstalment[]`
  - `guaranteeRequests`: `GuaranteeRequest[]`
- **Indexes:** `[borrowerId, status]`, `[status, disbursementValueDate]`

> **As implemented in P3-04 (migration `20261117090000_p3_04_loan_workflow`).** The live `loans` table keeps
> its earlier column names (`userId`, `duration`, `approvedBy`, `requestedAt`, …); `applicationFeePaid` is not a
> column — the fee is a `FeeAssessment` (`feeType = LOAN_APPLICATION`, `targetId = loan.id`) whose `PAID` status
> is derived from its active `FEE` payment allocations. Borrower acceptance and its PDF evidence live in
> `BorrowerOfferAcceptance` (one row per loan, `termsVersion` of the offer). Added by P3-04:
>
> - `LoanStatus` values `AWAITING_RECONSENT` (approved with a different amount/term, D-10), `CANCELLED`
>   (member withdrew, or the guarantor withdrew consent after approval) and `EXPIRED` (offer not accepted in
>   time). `DISBURSED` remains only for legacy rows (P5-04 cleanup); disbursement moves `ACCEPTED → ACTIVE`.
> - `requestedDurationMonths Int?` — the term applied for (`duration` holds the offered/approved term).
> - `termsVersion Int @default(1)` — bumped when the approval changes the terms; the guarantee and the
>   borrower offer must carry the same version before disbursement.
> - `approvalNote String?`, `offerExpiresAt DateTime?` (setting `loanOfferValidityDays`, OQ-13),
>   `cancelledAt DateTime?`, `completedAt DateTime?`.
> - `disbursementValueDate DateTime? @db.Date` — schedule anchor; `disbursementId String? @unique` →
>   `Disbursement` (`onDelete: Restrict`; the disbursement's evidence is the `StoredFile` with
>   `associatedType = 'DISBURSEMENT'`).
> - Index `[status, offerExpiresAt]` for the offer-expiry job.
> - `outstandingBalance` / `totalRepaid` are display caches recomputed from the instalments after every payment.
> - CHECK constraints: `loans_requested_amount_positive`, `loans_approved_amount_valid` (> 0 and
>   ≤ `requestedAmount`), `loans_duration_range` (1–12), `loan_instalments_amounts_non_negative`,
>   `loan_instalments_not_overpaid` (principal/interest paid ≤ due). Added `NOT VALID` so legacy development
>   rows are not rejected; every new or updated row is checked.

#### 3.7.2 `LoanInstalment`
Persisted monthly instalment with separate principal and interest portions (§2.9).
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `loanId`: `String`
  - `instalmentNumber`: `Int` (1 to `durationMonths`)
  - `dueDate`: `DateTime @db.Date` (`addMonthsClamped(disbursementValueDate, instalmentNumber)`)
  - `principalDue`: `Decimal @db.Decimal(15, 2)`
  - `interestDue`: `Decimal @db.Decimal(15, 2)`
  - `principalPaid`: `Decimal @default(0) @db.Decimal(15, 2)`
  - `interestPaid`: `Decimal @default(0) @db.Decimal(15, 2)`
  - `penaltyAssessed`: `Decimal @default(0) @db.Decimal(15, 2)`
  - `penaltyPaid`: `Decimal @default(0) @db.Decimal(15, 2)`
  - `status`: `InstalmentStatus` (`PENDING`, `IN_REVIEW`, `COMPLETED`, `ONGOING`, `OVERDUE`, `WAIVED`)
  - `shieldedUntil`: `DateTime?`
- **Unique Constraint:** `@@unique([loanId, instalmentNumber])`
- **Relations:** `loan`: `Loan` (`onDelete: Restrict`), `penalties`: `LoanPenaltyAccrual[]`
- **Indexes:** `[dueDate, status]`

#### 3.7.3 `LoanPenaltyAccrual`
Catch-up daily penalty assessment record (§2.2).
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `loanInstalmentId`: `String`
  - `penaltyDate`: `DateTime @db.Date`
  - `amount`: `Decimal @db.Decimal(15, 2)`
  - `journalEntryId`: `String`
  - `reversedAt`: `DateTime?`
  - `reversedReason`: `String?`
  - `createdAt`: `DateTime @default(now())`
- **Unique Constraint:** `@@unique([loanInstalmentId, penaltyDate])`
- **Relations:**
  - `instalment`: `LoanInstalment` (`onDelete: Restrict`)
  - `journalEntry`: `JournalEntry` (`onDelete: Restrict`)

#### 3.7.4 `GuaranteeRequest`
Formal request for guarantee support sent to another active member (§2.1, §2.7).
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `targetType`: `GuaranteeTargetType` (`LOAN`, `EAJO`)
  - `targetLoanId`: `String?`
  - `targetEAjoMemberId`: `String?`
  - `applicantId`: `String`
  - `guarantorId`: `String`
  - `requestedAmount`: `Decimal @db.Decimal(15, 2)`
  - `consentedAmount`: `Decimal? @db.Decimal(15, 2)`
  - `status`: `GuaranteeRequestStatus` (`PENDING`, `CONSENTED`, `DECLINED`, `AWAITING_RECONSENT`, `RELEASED`, `REPLACED`, `CANCELLED`)
  - `termsVersion`: `Int @default(1)`
  - `consentedAt`: `DateTime?`
  - `declinedAt`: `DateTime?`
  - `consentFileId`: `String?`
  - `declineReason`: `String?`
  - `createdAt`: `DateTime @default(now())`
- **Relations:**
  - `applicant`: `User` (`onDelete: Restrict`)
  - `guarantor`: `User` (`onDelete: Restrict`)
  - `targetLoan`: `Loan?` (`onDelete: Restrict`)
  - `targetEAjoMember`: `EAjoMember?` (`onDelete: Restrict`)
  - `consentFile`: `StoredFile?` (`onDelete: Restrict`)
  - `reservations`: `GuaranteeReservation[]`
- **Indexes:** `[guarantorId, status]`, `[applicantId]`

#### 3.7.5 `GuaranteeReservation`
Held guarantor savings capacity linked to an obligation (§2.1).
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `guaranteeRequestId`: `String`
  - `guarantorId`: `String`
  - `obligationType`: `GuaranteeTargetType` (`LOAN`, `EAJO`)
  - `obligationId`: `String`
  - `reservedAmount`: `Decimal @db.Decimal(15, 2)`
  - `status`: `ReservationStatus` (`ACTIVE`, `RELEASED`, `CONSUMED`)
  - `releasedAt`: `DateTime?`
  - `releaseReason`: `String?`
  - `createdAt`: `DateTime @default(now())`
- **Relations:**
  - `guaranteeRequest`: `GuaranteeRequest` (`onDelete: Restrict`)
  - `guarantor`: `User` (`onDelete: Restrict`)
- **Indexes:** `[guarantorId, status]`, `[obligationType, obligationId]`

---

### 3.8 Domain: E-Ajo Architecture

#### 3.8.1 `EAjoMember`
Member participation in an E-Ajo group cycle (§1.5, §2.8).
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `groupId`: `String`
  - `userId`: `String`
  - `slotNumber`: `Int` (1 to `totalSlots`)
  - `expectedPayout`: `Decimal @db.Decimal(15, 2)` (`c × N`)
  - `advanceAmount`: `Decimal @db.Decimal(15, 2)` (`c × (N - s)`)
  - `earlySlotPenaltyPercent`: `Decimal @db.Decimal(7, 4)` (Snapshotted at activation)
  - `earlySlotPenalty`: `Decimal @db.Decimal(15, 2)` (`advanceAmount × penaltyPercent / 100`)
  - `netPayout`: `Decimal @db.Decimal(15, 2)` (`expectedPayout - earlySlotPenalty`)
  - `latePenaltyDailyPercent`: `Decimal @db.Decimal(7, 4)`
  - `penaltyCapType`: `PenaltyCapType`
  - `penaltyCapValue`: `Decimal @db.Decimal(15, 2)`
  - `status`: `EAjoMemberStatus` (`PENDING`, `APPROVED`, `ACTIVE`, `COMPLETED`, `CANCELLED`, `REJECTED`)
  - `approvedAt`: `DateTime?`
  - `approvedById`: `String?`
  - `cancelledAt`: `DateTime?`
  - `createdAt`: `DateTime @default(now())`
  - `updatedAt`: `DateTime @updatedAt`
- **Unique Constraint:** `@@unique([groupId, userId])`
- **Relations:**
  - `group`: `EAjoGroup` (`onDelete: Restrict`)
  - `user`: `User` (`onDelete: Restrict`)
  - `approvedBy`: `User?` (`onDelete: Restrict`)
  - `periods`: `EAjoContributionPeriod[]`
  - `payout`: `EAjoPayout?`
  - `guaranteeRequests`: `GuaranteeRequest[]`
- **Indexes:** `[userId, status]`, `[groupId, slotNumber]`

#### 3.8.2 `EAjoContributionPeriod`
Monthly contribution schedule row for a participant.
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `eAjoMemberId`: `String`
  - `periodNumber`: `Int` (1 to `totalSlots`)
  - `dueDate`: `DateTime @db.Date` (`addMonthsClamped(startDate, periodNumber - 1)`)
  - `expectedAmount`: `Decimal @db.Decimal(15, 2)`
  - `paidAmount`: `Decimal @default(0) @db.Decimal(15, 2)`
  - `penaltyAssessed`: `Decimal @default(0) @db.Decimal(15, 2)`
  - `penaltyPaid`: `Decimal @default(0) @db.Decimal(15, 2)`
  - `status`: `PeriodStatus` (`PENDING`, `IN_REVIEW`, `COMPLETED`, `ONGOING`, `OVERDUE`, `WAIVED`)
  - `shieldedUntil`: `DateTime?`
- **Unique Constraint:** `@@unique([eAjoMemberId, periodNumber])`
- **Relations:** `eAjoMember`: `EAjoMember` (`onDelete: Restrict`), `penalties`: `EAjoPenaltyAccrual[]`
- **Indexes:** `[dueDate, status]`

#### 3.8.3 `EAjoPayout`
Dedicated payout tracking record per participant (§2.8, D-03).
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `eAjoMemberId`: `String @unique`
  - `payoutMonth`: `Int` (Equals `slotNumber`)
  - `expectedPayout`: `Decimal @db.Decimal(15, 2)`
  - `advanceAmount`: `Decimal @db.Decimal(15, 2)`
  - `earlySlotPenaltyPercent`: `Decimal @db.Decimal(7, 4)`
  - `earlySlotPenalty`: `Decimal @db.Decimal(15, 2)`
  - `netPayout`: `Decimal @db.Decimal(15, 2)`
  - `status`: `EAjoPayoutStatus` (`NOT_ELIGIBLE`, `ELIGIBLE`, `APPROVED`, `PAID`, `FAILED`, `HELD`)
  - `approvedAt`: `DateTime?`
  - `approvedById`: `String?`
  - `disbursedAt`: `DateTime?`
  - `disbursedById`: `String?`
  - `disbursementId`: `String? @unique`
  - `holdReason`: `String?`
  - `createdAt`: `DateTime @default(now())`
- **Relations:**
  - `eAjoMember`: `EAjoMember` (`onDelete: Restrict`)
  - `approvedBy`: `User?` (`onDelete: Restrict`)
  - `disbursedBy`: `User?` (`onDelete: Restrict`)
  - `disbursement`: `Disbursement?` (`onDelete: Restrict`)
- **Indexes:** `[status, payoutMonth]`

#### 3.8.4 `EAjoPenaltyAccrual`
Catch-up daily penalty assessment for late e-ajo contributions (§2.3).
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `contributionPeriodId`: `String`
  - `penaltyDate`: `DateTime @db.Date`
  - `amount`: `Decimal @db.Decimal(15, 2)`
  - `journalEntryId`: `String`
  - `reversedAt`: `DateTime?`
  - `reversedReason`: `String?`
  - `createdAt`: `DateTime @default(now())`
- **Unique Constraint:** `@@unique([contributionPeriodId, penaltyDate])`
- **Relations:**
  - `period`: `EAjoContributionPeriod` (`onDelete: Restrict`)
  - `journalEntry`: `JournalEntry` (`onDelete: Restrict`)

---

#### 3.8.5 As implemented in P3-05 (migration `20261117090000_p3_05_eajo_slots`)

The physical schema keeps the P2 column names (`EAjoMember.payoutPosition` is the slot number; `contributionDue`/`contributionPaid` on periods). P3-05 changed:

- `EAjoMember`: dropped `@@unique([groupId, payoutPosition])` (members may share a slot, §2.8 rule 2) and added `@@index([groupId, payoutPosition])`; `guarantorName`, `guarantorPhoneNumber`, `bankName`, `accountNumber`, `accountName` are now optional legacy fields (the guarantor is a member linked by `GuaranteeReservation`; payouts go to the member's verified `BankAccount`); added `activatedAt`, `completedAt`, `cancelledAt`, `cancelledById`, `cancellationReason`. `feePercentage`/`feeAmount`/`totalExpectedPayout`/`netPayoutAmount` hold the join-time preview and are overwritten with the activation snapshot.
- `EAjoGroup`: added `minParticipants Int?` (optional activation threshold), `activatedAt`, `activatedById`, `completedAt`.
- `EAjoPayout`: added `payoutDueDate @db.Date` (due date of period `s`), `eligibleAt`, `heldAt`, `heldById`, `holdReason`, `disbursedById`, `disbursementEvidenceFileId`, `disbursementId String? @unique` (FK → `Disbursement`, back-relation `Disbursement.eajoPayout`), `contributionsHeldAtPayout Decimal(15,2)?`, `journalEntryId`, `cancelledAt`; index `[status, payoutDueDate]`. `disbursedAt @db.Date` is the payout value date.
- `EAjoPayoutStatus`: added `HELD` and `FAILED` (FAILED is used by P3-09).
- CHECK constraints: group contribution `> 0`, `totalSlots IN (4,6,12)`, `maxMembersPerSlot`/`minParticipants ≥ 1`, late % in [0,100], cap `> 0`; slot penalty % in [0,100] and slot ≥ 1; participant slot ≥ 1; period amounts non-negative with `contributionPaid ≤ contributionDue`; penalty accrual `> 0`; payout `netPayout = expectedPayout − earlySlotPenalty`, `0 ≤ earlySlotPenalty ≤ advanceAmount < expectedPayout`.

Ledger references: contribution, payout, penalty and cancellation-refund journal lines carry `accountRefId = EAjoMember.id`, so `EAJO_CONTRIBUTION_LIABILITY` / `EAJO_ADVANCE_RECEIVABLE` balances per participant are derived from the journal.

---

### 3.9 Domain: Recovery & Settlement

#### 3.9.1 `RecoveryCase`
Case management file for overdue obligations reaching Day +15 (§1.7, §2.4, D-06).
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `caseNumber`: `String @unique` (e.g. `REC-000001`)
  - `obligationType`: `RecoveryObligationType` (`LOAN`, `EAJO`)
  - `obligationId`: `String`
  - `memberId`: `String`
  - `status`: `RecoveryCaseStatus` (`ELIGIBLE`, `NOTICE_ISSUED`, `ON_HOLD`, `READY_FOR_EXECUTION`, `EXECUTED`, `CLOSED_PAID`, `CLOSED_WAIVED`, `CLOSED_WRITTEN_OFF`)
  - `outstandingPrincipal`: `Decimal @db.Decimal(15, 2)`
  - `outstandingInterest`: `Decimal @db.Decimal(15, 2)`
  - `outstandingPenalties`: `Decimal @db.Decimal(15, 2)`
  - `noticeIssuedAt`: `DateTime?`
  - `noticeIssuedById`: `String?`
  - `noticeDeadlineDate`: `DateTime? @db.Date` (7 days after notice A-10)
  - `holdReason`: `String?`
  - `holdUntilDate`: `DateTime? @db.Date`
  - `closedAt`: `DateTime?`
  - `closedById`: `String?`
  - `closeReason`: `String?`
  - `createdAt`: `DateTime @default(now())`
- **Unique Constraint:** `@@unique([obligationType, obligationId])`
- **Relations:**
  - `member`: `User` (`onDelete: Restrict`)
  - `noticeIssuedBy`: `User?` (`onDelete: Restrict`)
  - `closedBy`: `User?` (`onDelete: Restrict`)
  - `actions`: `RecoveryAction[]`
- **Indexes:** `[memberId, status]`, `[status]`

#### 3.9.2 `RecoveryAction`
Audit and execution record of an approved recovery waterfall attempt (§2.4).
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `recoveryCaseId`: `String`
  - `attemptNumber`: `Int`
  - `recoveredFromWallet`: `Decimal @default(0) @db.Decimal(15, 2)`
  - `recoveredFromOwnSavings`: `Decimal @default(0) @db.Decimal(15, 2)`
  - `recoveredFromGuarantor`: `Decimal @default(0) @db.Decimal(15, 2)`
  - `guarantorId`: `String?`
  - `totalRecovered`: `Decimal @db.Decimal(15, 2)`
  - `approvedById`: `String` (Different from notice issuer under dual control A-19)
  - `executedAt`: `DateTime @default(now())`
  - `journalEntryId`: `String`
  - `idempotencyKey`: `String @unique`
- **Unique Constraint:** `@@unique([recoveryCaseId, attemptNumber])`
- **Relations:**
  - `recoveryCase`: `RecoveryCase` (`onDelete: Restrict`)
  - `guarantor`: `User?` (`onDelete: Restrict`)
  - `approvedBy`: `User` (`onDelete: Restrict`)
  - `journalEntry`: `JournalEntry` (`onDelete: Restrict`)

#### 3.9.2A As implemented in P3-06B (migration `20261202100000_p3_06b_recovery_cases`)

The physical model differs from the P2-00 design above (which stays as the original intent):

- **`RecoveryCase`** (`recovery_cases`): `obligationType` is `RecoveryObligationType` (`LOAN_INSTALMENT` | `EAJO_PERIOD`) and `obligationId` is the `LoanInstalment.id` or `EAjoContributionPeriod.id` (one case per instalment/period, `@@unique([obligationType, obligationId])`, plus `idempotencyKey @unique` = `recovery-case:{obligationType}:{obligationId}`). Denormalised `loanId` / `eajoMemberId`, `borrowerId` (FK `User`), `guarantorId` (FK `User`), `guaranteeReservationId`, `dueDate @db.Date`. Workflow fields: `status`, `statusBeforeHold` (restored on release), `noticeIssuedAt`, `noticeIssuedById`, `noticeDeadline @db.Date`, `holdReason`, `holdUntil @db.Date`, `amountDueSnapshot` + `penaltyDueSnapshot` / `interestDueSnapshot` / `principalDueSnapshot` (what the notice stated), `executionAttempts`, `totalRecovered`, `closedAt`, `closedById`, `closureReason`. No case number: the queue identifies cases by member and obligation. Live balances are always read from the instalment/period, never stored on the case.
- **`RecoveryAction`** (`recovery_actions`, append-only): one row per event — `type` `RecoveryActionType` (`OPENED`, `REOPENED`, `NOTICE_ISSUED`, `MARKED_READY`, `HELD`, `HOLD_RELEASED`, `PENALTIES_WAIVED`, `EXECUTED`, `CLOSED_PAID`, `CLOSED_WAIVED`), `actorId` (FK `User`, null for the scheduler), `fromStatus`/`toStatus`, `attemptNumber`, `idempotencyKey @unique` (`recovery:{caseId}:{attempt}` on executions), `reason`, `amount`, `details Json` (per-step amounts, applied components, payment and journal ids), `isSingleOperator`.
- **`RecoveryFunding`** (`recovery_fundings`): one row per waterfall source used by an execution — `source` `RecoveryFundingSource` (`WALLET`, `OWN_SAVINGS`, `GUARANTOR_SAVINGS`), `payerId` (FK `User`, whose money), `savingsId` / `savingsLotId` (one row per lot touched), `guaranteeReservationId` (guarantor stage), `amount > 0`, `interestForfeited`, `paymentId`, `journalEntryId`, `reversedAt` (for P3-09). A lot's principal still available for recovery = `SavingsLot.principal − Σ active fundings` of that lot.
- Money moved by an execution is an ordinary `Payment` with `source = RECOVERY` (one per waterfall step, idempotency key `recovery:{caseId}:{attempt}:{source}`) with ACTIVE `PaymentAllocation`s on the instalment/period, so the lateness engine, statuses and reversals treat it like any other payment. Journal entries: `sourceType = 'RECOVERY'`, key `recovery-je:{caseId}:{attempt}:{source}`; debit `MEMBER_WALLET_LIABILITY` or `SAVINGS_PRINCIPAL_LIABILITY` (per plan, `memberId` = payer), credit the loan/e-ajo receivable or contribution account per component. Waivers: `postPenaltyWaiver` with key `recovery-waiver:{caseId}:{n}`.
- Write-off (OQ-19 option a, migration `20261202130000_p3_06b_write_off_columns`): `LoanInstalment.principalWrittenOff`, `interestWrittenOff` (`Decimal(15,2)`, default 0) and `EAjoContributionPeriod.contributionWrittenOff` (default 0), plus `writtenOffOn @db.Date` on both; written-off penalties go to `penaltyWaived`. Outstanding = due − paid − written off (− waived for penalties). CHECKs: written-off ≥ 0; `principalWrittenOff ≤ principalDue`, `interestWrittenOff ≤ interestDue`; `contributionPaid + contributionWrittenOff ≤ contributionDue`. `RecoveryActionType` gains `WRITTEN_OFF`. Journal: `sourceType = 'RECOVERY_WRITE_OFF'`, key `recovery-writeoff:{caseId}`, `Dr BAD_DEBT_EXPENSE / Cr` receivables.
- Other tables touched: `SavingsLot.forfeitReason` may now be `RECOVERY` (no schema change; the value is a string); a plan whose principal is fully recovered becomes `WITHDRAWN` with `withdrawalKind = RECOVERY`.
- CHECK constraints: `recovery_fundings.amount > 0`; `recovery_cases.totalRecovered >= 0`, `executionAttempts >= 0`, `amountDueSnapshot IS NULL OR >= 0`; obligation reference present (`LOAN_INSTALMENT` ⇒ `loanId`, `EAJO_PERIOD` ⇒ `eajoMemberId`); `recovery_actions.amount IS NULL OR >= 0`.


Staff task raised when a reversal leaves a lock or guarantee under-funded (§2.10 rule 6).
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `memberId`: `String`
  - `alertType`: `String`
  - `details`: `Json`
  - `severity`: `AlertSeverity` (`MEDIUM`, `HIGH`, `CRITICAL`)
  - `status`: `AlertStatus` (`OPEN`, `RESOLVED`)
  - `resolvedById`: `String?`
  - `resolvedAt`: `DateTime?`
  - `createdAt`: `DateTime @default(now())`
- **Relations:** `member`: `User` (`onDelete: Restrict`), `resolvedBy`: `User?` (`onDelete: Restrict`)
- **Indexes:** `[status, severity]`

#### 3.9.4 `MemberSettlementCase` (as implemented in P3-11)
One case per member settles the account after death or exit (§1.8, §2.13, A-16, D-18). Migration
`20261203150000_p3_11_member_settlement` (re-runnable).
- **Fields:** `id`, `caseNumber @unique` (`SET-000001`, `lockSequence(tx, 'SET')`), `memberId`, `type`: `SettlementCaseType`
  (`DECEASED`, `EXIT`, `OTHER`), `eventDate @db.Date` (date of death/exit: no late penalty on or after it, A-16), `status`:
  `SettlementCaseStatus`, `reason`, `notes?`, `openedById`, `openedAt`; the member's account state before the case
  (`priorIsActive`, `priorDeactivationReason?`, `priorDeactivatedAt?`, `priorDeactivatedById?`, restored on cancel);
  `awaitingClaimAt?`; `computedById?`, `computedAt?`, `summary Json?` (the `SettlementSummary` the owner approves);
  `netAmount Decimal(15,2)?` (fixed on approval, CHECK ≥ 0); `approvedById?`, `approvedAt?`; `payableJournalEntryId? @unique`
  (the `settlement-payable:{caseId}` entry); `payingAt?`; `closedById?`, `closedAt?`, `closeNote?`; `cancelledById?`,
  `cancelledAt?`, `cancelReason?`; `idempotencyKey @unique`; `updatedAt`.
- **Relations:** `member`, `openedBy`, `computedBy`, `approvedBy`, `closedBy`, `cancelledBy` → `User` (`Restrict`);
  `payableJournalEntry` → `JournalEntry`; `contactLogs`, `payees`, `documents`.
- **Indexes:** `memberId`, `[status, openedAt]`; partial unique index `member_settlement_cases_one_per_member` on
  `memberId WHERE status <> 'CANCELLED'` (a closed case still counts: the account is never reopened through a new case).
- **Freeze:** opening sets `User.isActive = false`, `deactivationReason` `DECEASED`/`EXITED`/`OTHER`, bumps `sessionVersion`
  and revokes `UserSession` rows; open wallet withdrawals are rejected. `assertNoSettlementCase` (`settlement-freeze.ts`)
  refuses new loans/savings/e-ajo applications, approvals, disbursements and payouts for the member while any non-cancelled
  case exists. Receipts already submitted can still be reviewed.

#### 3.9.5 `SettlementContactLog` (P3-11)
- **Fields:** `id`, `settlementCaseId`, `contactedOn @db.Date` (not in the future), `method`: `SettlementContactMethod`
  (`PHONE`, `IN_PERSON`, `EMAIL`, `SMS`, `LETTER`, `OTHER`), `contactPerson`, `relationship: Relationship?`,
  `nextOfKinId?` (`SetNull`; must be the member's own next of kin), `summary`, `staffUserId`, `createdAt`.
- **Indexes:** `[settlementCaseId, contactedOn]`. Audit `SETTLEMENT.NOK_CONTACT_LOGGED`.

#### 3.9.6 `SettlementPayee` (P3-11)
- **Fields:** `id`, `settlementCaseId`, `name`, `relationship`, `nextOfKinId?`, `bankName`, `bankCode`, `accountNumber`,
  `accountName` (resolved by the bank provider; must match `name`, `ACCOUNT_NAME_MISMATCH`), `isVerified`, `verifiedAt?`,
  `percentage Decimal(5,2)` (CHECK > 0 and ≤ 100; active payees total exactly 100.00 before payouts start), `amount Decimal(15,2)?`
  (set when payouts start, CHECK ≥ 0; rounding remainder to the last payee), `status`: `SettlementPayeeStatus` (`PENDING`,
  `PAID`, `REMOVED`), `disbursementId? @unique`, `createdById`, `removedById?`, `removedAt?`, `removeReason?`, timestamps.
- **Indexes:** `[settlementCaseId, status]`.

#### 3.9.7 `SettlementDocument` (P3-11)
Private claim documents and payout evidence. `fileId @unique` → `StoredFile` (`associatedType = 'SettlementDocument'`,
`ownerUserId = null`); readable only by the OWNER and `SETTLEMENTS_MANAGE` staff, each view audited
`SETTLEMENT.DOCUMENT_VIEWED`. `kind`: `SettlementDocumentKind` (`DEATH_CERTIFICATE`, `EXIT_LETTER`, `ID_DOCUMENT`,
`LETTER_OF_ADMINISTRATION`, `AFFIDAVIT`, `PAYOUT_EVIDENCE`, `OTHER`), `description?`, `uploadedById`, `createdAt`.

#### 3.9.8 `Disbursement` change (P3-11)
`bankAccountId` is nullable. Only `MEMBER_SETTLEMENT` disbursements leave it empty (CHECK
`disbursements_bank_account_required`): the payee is not a member, so the verified account snapshot lives on `SettlementPayee`.
The generic disbursement flow refuses `MEMBER_SETTLEMENT` (`USE_SETTLEMENT_FLOW`).

#### 3.9.9 Settlement journal entries (P3-11)
- `settlement-savings:{caseId}:{savingsId}` — Dr `SAVINGS_PRINCIPAL_LIABILITY` (+ Dr `SAVINGS_INTEREST_PAYABLE` for interest
  accrued up to the event date) / Cr `MEMBER_WALLET_LIABILITY`. Accruals dated after the event date are reversed first
  (`SETTLEMENT_EVENT_DATE`). The plan becomes `WITHDRAWN` with `withdrawalKind = SETTLEMENT`.
- E-ajo participations before payout are cancelled with `cancelEAjoParticipant` (refund to the wallet, penalties deducted).
- `settlement-apply:{caseId}` — `applyWalletInTx` (`MEMBER` mode, targets LOAN → EAJO after payout → FEE).
- `settlement-payable:{caseId}` — Dr `MEMBER_WALLET_LIABILITY` / Cr `MEMBER_SETTLEMENT_PAYABLE` (ref `SETTLEMENT_CASE`).
- `settlement-payout:{payeeId}` — Dr `MEMBER_SETTLEMENT_PAYABLE` / Cr `COOPERATIVE_CASH`, value date of the transfer.

---

#### 3.9.x `CapacityBreachAlert` (P3-09)
Raised when a reversal leaves a borrower's loans or a guarantor's reservations under-funded (§2.10 step 6). Nothing is seized.
- **Fields:** `id`, `kind`: `CapacityBreachKind` (`LOAN_SUPPORT_UNCOVERED`, `GUARANTOR_UNDERFUNDED`), `memberId`, `sourceType` (`PAYMENT_REVERSAL` | `DISBURSEMENT_REVERSAL`), `sourceId`, `requiredAmount`, `availableAmount`, `shortfall` (`Decimal(15,2)`, CHECK amounts ≥ 0 and shortfall > 0), `idempotencyKey @unique` (`capacity-breach:{sourceId}:{memberId}:{kind}`), `status`: `StaffTaskStatus` (`OPEN`, `RESOLVED`), `createdAt`, `resolvedAt?`, `resolvedById?`, `resolutionNote?`
- **Relations:** `member`, `resolvedBy` → `User` (`onDelete: Restrict`)
- **Indexes:** `[status, createdAt]`, `[memberId, status]`

#### 3.9.y `ManualCorrectionTask` (P3-09)
OWNER work raised when an automatic correction is refused (§2.10 step 4: a savings first deposit reversed while later lots exist).
- **Fields:** `id`, `kind`: `ManualCorrectionKind` (`SAVINGS_FIRST_DEPOSIT_REVERSAL`), `paymentId`, `memberId`, `savingsId?`, `requestedById`, `reason`, `idempotencyKey @unique` (`{kind}:{paymentId}`; a refused repeat reopens the same task), `status`: `StaffTaskStatus`, `createdAt`, `resolvedAt?`, `resolvedById?`, `resolutionNote?`
- **Relations:** `payment` → `Payment`; `member`, `requestedBy`, `resolvedBy` → `User` (all `onDelete: Restrict`)
- **Indexes:** `[status, createdAt]`
- Migration: `20261202150000_p3_09_reversals` (re-runnable).

---

### 3.10 Domain: Operations, Jobs & Auditing

#### 3.10.1 `AuditEvent`
Immutable tamper-evident operational activity log (§1.10).
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `actorId`: `String?`
  - `actorRole`: `UserRole?`
  - `action`: `String`
  - `entityType`: `String`
  - `entityId`: `String`
  - `beforeState`: `Json?`
  - `afterState`: `Json?`
  - `metadata`: `Json?`
  - `ipHash`: `String?`
  - `userAgent`: `String?`
  - `isSingleOperator`: `Boolean @default(false)` (Dual-control bypass flag A-19)
  - `timestamp`: `DateTime @default(now())`
- **Relations:** `actor`: `User?` (`onDelete: Restrict`)
- **Indexes:** `[entityType, entityId]`, `[actorId, timestamp]`, `[timestamp]`

#### 3.10.1A `Notification` (P4-02: recipient-specific delivery + outbox)
One row = **one recipient and one channel** (`IN_APP` or `EMAIL`). A message to several people is
several rows; `sendEmail` refuses a list of addresses. The rows are the outbox: services write them
inside the business transaction (`enqueueNotificationsSafely`, savepoint so a notification problem never
fails the transaction); emails are sent after the response (`after()`) or by `runNotificationDispatchJob`.
- **Fields added in P4-02:**
  - `title`: `String?` — in-app headline (email subject is `title – Crystal Kairos`)
  - `linkPath`: `String?` — authenticated in-app destination, a same-origin path resolved per recipient
    (`/dashboard/<memberId>/…`, `/admin/…`, `/security`); unsafe paths are dropped
  - `dedupeKey`: `String?` — business-event key (e.g. `payment-confirmed:<submissionId>`)
  - `attemptCount`: `Int @default(0)`, `lastAttemptAt`, `failedAt`: `DateTime?`, `failureCode`: `String?`
    (redacted code, e.g. `RESEND_SEND_FAILED`, `PROVIDER_BOUNCED`), `retryable`: `Boolean @default(true)`
- **Existing fields, meaning fixed by P4-02:** `status` is the *provider* state (email: `PENDING → SENT →
  DELIVERED`, or `FAILED`; in-app rows are stored `DELIVERED`); `readAt` is the *user-visible* read state of
  an in-app row; `body` is the rendered HTML (email) or plain text (in-app); `errorMsg` is redacted.
- **Relations:** `recipient`: `User` (`onDelete: Cascade` — users are soft-deactivated, so this only
  matters for test/migration clean-up); `triggerer`: `User?` (`onDelete: SetNull`)
- **Constraints/indexes:** `@@unique([dedupeKey, recipientId, channel])` (NULL keys never collide);
  `[recipientId, channel, readAt]` (unread badge); `[channel, status]` (dispatch job)
- **Enum `NotificationEventType`:** extended with the P4-02 catalogue; audience (MEMBER / STAFF / ANY) and
  default channels per event live in `features/notification/catalogue.ts`. UF-09 (migration
  `20261209114000_uf_09_bank_name_policy`) added `BANK_POLICY_CHANGED` (MEMBER, IN_APP + EMAIL) for one-time
  notifications when `bankNamePolicy` is tightened. OQ-42 (migration
  `20261210114645_account_security_signed_out_notice`) added `SIGNED_OUT_EVERYWHERE` (ANY, IN_APP + EMAIL), sent
  when the owner signs a user out of every session from the account-security panel.

#### 3.10.1B Email templates (P4-03, migration `20261203150000_p4_03_email_templates`)
Owner decision (wave 5 gate): a **controlled block editor**, no Tiptap and no raw HTML. Blocks are
`heading | paragraph | note | button | divider`; text may hold `{{variable}}`, `**bold**` and `[label](url)`.
Only the renderer (`features/notification/templates/renderer.ts`) emits tags; every text and value is escaped
and URLs must be http(s), mailto or an app path.
- **`NotificationTemplate` (existing table, extended):** `systemKey String? @unique` (code default it came
  from: `standard`, `member-application-received`, `membership-approved`, `membership-rejected`,
  `member-account-created`, `staff-account-created`), `eventType NotificationEventType?` (whose variables it may
  use; null = general), `previewText String?`, `blocks Json` (current revision), `currentVersion Int` (optimistic
  lock for saves), `archivedAt DateTime?` (soft delete; name gets a `[deleted …]` suffix), `createdById` /
  `updatedById` (plain user ids, no FK). `subject`, `htmlBody` (current revision rendered with sample data, for
  reference) and `variables` mirror the current revision. `isSystem` rows cannot be deleted.
- **`NotificationTemplateVersion` (new):** immutable revision — `templateId`, `version` (`@@unique([templateId,
  version])`), `subject`, `previewText`, `blocks`, `variables`, `createdById`, `createdAt`. FK `Restrict`.
- **`NotificationTemplateAssignment` (new):** `eventType` (PK) → `templateId` (FK `Restrict`), `assignedById`,
  `assignedAt`. No row = the stored `standard` system template, else the code default.
- **`Notification.templateVersionId String?`** (FK `Restrict`): the revision an email was rendered from (null =
  code default or built-in fallback layout). `body` keeps the rendered HTML, so later edits never change a sent
  message. `variables` stores the sender's extra variables / account-email variables with sensitive values
  (`setPasswordUrl`) replaced by `[REDACTED]`.
- **Variable allowlist:** `features/notification/templates/variables.ts` (base variables for every event,
  `EVENT_EXTRA_VARIABLES` per event, `ACCOUNT_EMAIL_VARIABLES` per account email).

#### 3.10.1C Custom and bulk notification campaigns (P4-05, migration `20261207125000_p4_05_custom_notifications`)
Allows staff with `NOTIFICATIONS_MANAGE` to preview, send immediately, schedule, or cancel custom/bulk member notifications without arbitrary client filters or shared recipient lists.
- **Enums:**
  - `NotificationAudienceType`: `SPECIFIC_MEMBERS`, `APPROVED_MEMBERS`, `ACTIVE_EAJO_PARTICIPANTS`, `MEMBERS_WITH_DUE_OBLIGATIONS`, `ALL_ACTIVE_MEMBERS`.
  - `NotificationCampaignCategory`: `ANNOUNCEMENT`, `ESSENTIAL`.
  - `NotificationCampaignStatus`: `SCHEDULED`, `DISPATCHING`, `SENT`, `CANCELLED`, `FAILED`.
- **`NotificationCampaign` (`notification_campaigns`):** `eventType` (default `ADMIN_BROADCAST`; `POLICY_UPDATE` supported for P4-07), `category`, `status`, `audienceType`, `audienceParams` (strictly validated JSON: `{ memberIds }` or `{ eajoGroupId }`), `channels` (non-empty `IN_APP` / `EMAIL`), `title`, `message`, `memberLinkPath` (allowlisted relative member dashboard path), `templateId` (FK `Restrict`, optional override), `eventDedupeKey` (optional cross-campaign deduplication key), `scheduledFor`, `dispatchedAt`, `recipientCount`, `enqueuedInAppCount`, `enqueuedEmailCount`, `errorMsg` (redacted), `createdById` (FK `Restrict`), `confirmedLargeSend`, `cancelledById` (FK `Restrict`), `cancelledAt`, `cancellationReason`.
- **CHECK constraints:** non-negative counts (`notification_campaigns_counts_nonneg`), non-empty channels (`notification_campaigns_channels_nonempty`), and `scheduledFor IS NOT NULL` whenever `status = 'SCHEDULED'` (`notification_campaigns_scheduled_has_time`).
- **`Notification.campaignId String?`** (FK `Restrict`, index `[campaignId, channel, status]`): links each per-recipient `Notification` row back to its originating campaign so individual delivery outcomes and retries are tracked independently.

#### 3.10.2 `JobRun` (as implemented in P4-04)
One run of one scheduled job for one **run key** — the Lagos calendar day for daily jobs, the UTC minute
(`YYYY-MM-DDTHH:MM`) for the hourly email dispatch. Several cron calls can advance the same run in
bounded batches; `cursor` is where the next call resumes, with the same `asOf`. Runner:
`lib/jobs/registry.ts`; runbook `docs/operations/scheduler.md`.
- **Fields:**
  - `id`: `String @id @default(uuid())`
  - `jobName`: `String`, `runKey`: `String`, `asOf`: `String` (Lagos date the run works as of)
  - `status`: `JobRunStatus` (`RUNNING`, `SUCCEEDED`, `FAILED`)
  - `cursor`: `String?` — opaque resume point (`LOAN:<id>` etc. for the penalty job)
  - `invocations`: `Int @default(0)` (calls that worked on it), `attempts`: `Int @default(0)` (failed calls; `FAILED` at 3)
  - `recordsProcessed`, `recordsFailed`: `Int @default(0)`
  - `errorMessage`: `String?` — one line, ≤ 500 chars, emails and long digit runs masked (`safeErrorSummary`)
  - `metadata`: `Json?` — `{ params, counts }`: per-run values fixed at the start (e.g. the reminder window's
    `since`) and summed counts; numbers only, no personal data
  - `trigger`: `String @default("CRON")` (`CRON`, `MANUAL` = forced, `TEST`)
  - `startedAt`, `lastProgressAt`: `DateTime @default(now())`, `finishedAt`: `DateTime?`
- **Constraints/indexes:** `@@unique([jobName, runKey])`; `[jobName, status, finishedAt]` (last success per job);
  `[startedAt]` (pruning). Hourly-dispatch runs older than 30 days are deleted by the frequent run.

#### 3.10.3 `JobLease` (as implemented in P4-04)
One row per job; an overlapping trigger cannot hold it at the same time (it reports the job as `busy`).
Taken with one `INSERT … ON CONFLICT DO UPDATE … WHERE leaseExpiresAt < now OR lockedBy = me`, renewed after
every batch, deleted at the end of the call; it expires by itself (budget + 60 s) if a call crashes.
- **Fields:**
  - `jobName`: `String @id`
  - `lockedBy`: `String` (random id per call)
  - `leaseAcquiredAt`: `DateTime @default(now())`
  - `leaseExpiresAt`: `DateTime`

#### 3.10.4 Settings added in P4-04 (`SocietySetting`)
- `dueReminderLeadDays` (3): due/maturity reminders and the guarantor-request reminder are sent this many days ahead/after.
- `jobStaleAlertHours` (36): the owner is alerted when a job has not succeeded for this long.

---

### 3.11 Domain: Pre-launch Member Import (P5-04)

#### 3.11.1 `ImportBatch` (`import_batches`)
One owner-approved, applied import run (dry runs write nothing).
- **Fields:** `id`, `sourceSystem` (label of the source records), `approvalHash` (sha256 over the label and both
  files — the owner approves exactly this value), `membersFileSha256`, `balancesFileSha256?`, `approvedById` (the
  OWNER), `summary` (`Json`: counts, source vs imported totals), `createdAt`.
- **Relations:** `approvedBy`: `User` (`onDelete: Restrict`), `records`: `ImportedRecord[]`.
- **Indexes:** `[sourceSystem]`.

#### 3.11.2 `ImportedRecord` (`imported_records`)
Traceability from a source row to what it created.
- **Fields:** `id`, `batchId`, `sourceSystem`, `sourceKind` (`MEMBER` | `OPENING_BALANCE`), `sourceRowId`,
  `entityType` (`User` | `JournalEntry`), `entityId`, `createdAt`.
- **Relations:** `batch`: `ImportBatch` (`onDelete: Restrict`).
- **Constraints:** unique `[sourceSystem, sourceKind, sourceRowId]` — the idempotency key of the import; index
  `[entityType, entityId]`.
- Opening balances are journal entries `opening-balance:{sourceSystem}:{sourceRowId}` (`sourceType`
  `OPENING_BALANCE`): Dr `OPENING_BALANCE_EQUITY` / Cr `MEMBER_WALLET_LIABILITY` (member), dated on the row's
  `as_of`, posted by the approving OWNER. Format and procedure: `docs/operations/member-import.md`.

### 3.12 Removed legacy models (P5-04)

`Transaction` (+ enums `TransactionType`, `TransactionStatus`, `TransactionCategory`), the single-user `EAjo`,
`AjoFeeConfig`, the `LoanSettings` singleton, `Membership.tier` (+ `MembershipTier`) and the free-text
`guarantorName`/`guarantorPhoneNumber`/`bankName`/`accountNumber`/`accountName` columns of `EAjoMember` were removed
from the Prisma schema by the forward migration `p5_04_remove_legacy_models`. Nothing was deleted: the tables (with
their enums) were moved into the `legacy_archive` PostgreSQL schema, which Prisma does not manage, and the dropped
columns' values were copied to `legacy_archive.membership_tiers` and `legacy_archive.e_ajo_member_legacy_fields`. The
app never reads `legacy_archive`; the owner may drop it after launch.

### 3.13 Query-performance indexes (P5-03)

Migration `p5_03_query_indexes` adds six plain b-tree indexes, each checked with `EXPLAIN ANALYZE` on synthetic volume
(plans and timings in `docs/operations/performance.md`). No table, column or enum changed.

| Index | Serves |
|---|---|
| `payment_submissions (status, submittedAt)` | receipt review queue (`SUBMITTED`, oldest first) and its counts; dashboard "receipts waiting" |
| `payment_submissions (confirmedAt)` | "Recently confirmed" receipts and the dashboard's latest decisions (both filter `confirmedAt IS NOT NULL`) |
| `payments (confirmedAt)` | reversals page, payments newest first |
| `loans (createdAt)` | admin loans list, newest first |
| `savings (createdAt)` | admin savings plans list, newest first |
| `users (role, createdAt)` | admin members list (`role = USER`) |

The guide's other suggestions already existed: `(status, dueDate)` on `loan_instalments`, `savings_periods` and
`e_ajo_contribution_periods`; `(affectedUserId, createdAt)`, `(actorId, createdAt)`, `(entityType, entityId, createdAt)`
and `(action, createdAt)` on `audit_events`; `(recipientId, channel, readAt)` on `notifications`.

### 3.14 Public endpoint rate limits (UF-02)

Migration `uf_02_rate_limit_counters` adds `RateLimitCounter` (`rate_limit_counters`), a fixed-window counter used by
`consumeRateLimit` (`lib/services/rate-limit.service.ts`) for public, unauthenticated endpoints. First user: the
registration bank lookup (per IP and per email, OQ-39).

| Column | Type | Notes |
|---|---|---|
| `key` | `TEXT` PK | `<scope>:<sha256(identifier)>`; IPs and emails are never stored in clear |
| `windowStart` | `TIMESTAMP(3)` | start of the current window; a call after `windowStart + window` starts a new one |
| `count` | `INT` default 0 | calls in the current window |
| `updatedAt` | `TIMESTAMP(3)` | indexed; rows idle for a day are deleted opportunistically by the service |

Each call is one `INSERT … ON CONFLICT DO UPDATE … RETURNING`, so concurrent calls cannot both pass the limit. The
table holds no financial data and nothing references it.

---

## 4. PostgreSQL Raw-SQL `CHECK` Constraints Registry

The database engine enforces mathematical and structural invariants through raw-SQL `CHECK` constraints added in the migration. Application code must never be the sole line of defense.

```sql
-- 1. Monetary Amount Non-Negativity and Positivity
ALTER TABLE payment_submissions
  ADD CONSTRAINT chk_payment_submissions_amount_positive
  CHECK (claimed_amount > 0);

ALTER TABLE payments
  ADD CONSTRAINT chk_payments_amount_positive
  CHECK (total_confirmed_amount > 0);

ALTER TABLE payment_allocations
  ADD CONSTRAINT chk_payment_allocations_amount_positive
  CHECK (amount > 0);

ALTER TABLE disbursements
  ADD CONSTRAINT chk_disbursements_amount_positive
  CHECK (amount > 0);

ALTER TABLE wallet_withdrawals
  ADD CONSTRAINT chk_wallet_withdrawals_amount_positive
  CHECK (amount > 0);

ALTER TABLE fee_assessments
  ADD CONSTRAINT chk_fee_assessments_amount_positive
  CHECK (amount >= 0);

-- 2. Double-Entry Debit/Credit Exclusivity & Non-Negativity
ALTER TABLE journal_lines
  ADD CONSTRAINT chk_journal_lines_debit_credit_valid
  CHECK (
    (debit >= 0 AND credit >= 0) AND
    (
      (debit > 0 AND credit = 0) OR
      (credit > 0 AND debit = 0)
    )
  );

-- 3. Percentages Bounds [0, 100]
ALTER TABLE loan_term_rates
  ADD CONSTRAINT chk_loan_term_rates_interest_percent
  CHECK (monthly_interest_rate_percent >= 0 AND monthly_interest_rate_percent <= 100),
  ADD CONSTRAINT chk_loan_term_rates_penalty_percent
  CHECK (late_penalty_daily_percent >= 0 AND late_penalty_daily_percent <= 100);

ALTER TABLE savings_product_term_rates
  ADD CONSTRAINT chk_savings_term_rates_percent
  CHECK (term_rate_percent >= 0 AND term_rate_percent <= 100);

ALTER TABLE e_ajo_groups
  ADD CONSTRAINT chk_eajo_groups_penalty_percent
  CHECK (late_penalty_daily_percent >= 0 AND late_penalty_daily_percent <= 100);

ALTER TABLE e_ajo_slot_policies
  ADD CONSTRAINT chk_eajo_slot_policies_percent
  CHECK (early_slot_penalty_percent >= 0 AND early_slot_penalty_percent <= 100);

ALTER TABLE settlement_payees
  ADD CONSTRAINT chk_settlement_payees_percent
  CHECK (percentage_share > 0 AND percentage_share <= 100);

-- 4. Term Durations [1, 12]
ALTER TABLE loans
  ADD CONSTRAINT chk_loans_duration_months
  CHECK (duration_months >= 1 AND duration_months <= 12);

-- Implemented in P3-03 (migration 20261117090000_p3_03_savings_workflows):
ALTER TABLE savings ADD CONSTRAINT savings_duration_months_check CHECK ("durationMonths" >= 1 AND "durationMonths" <= 12);
ALTER TABLE savings ADD CONSTRAINT savings_rate_snapshot_check CHECK ("ratePercentSnapshot" >= 0 AND "ratePercentSnapshot" <= 100);
ALTER TABLE savings ADD CONSTRAINT savings_balances_nonneg_check CHECK ("currentBalance" >= 0 AND "totalDeposited" >= 0);
ALTER TABLE savings ADD CONSTRAINT savings_target_amount_check CHECK ("targetAmount" IS NULL OR "targetAmount" > 0);
ALTER TABLE savings ADD CONSTRAINT savings_withdrawal_amounts_check CHECK (("withdrawalPrincipal" IS NULL OR "withdrawalPrincipal" >= 0) AND ("withdrawalInterest" IS NULL OR "withdrawalInterest" >= 0));
ALTER TABLE savings_lots ADD CONSTRAINT savings_lots_principal_check CHECK ("principal" > 0);
ALTER TABLE savings_interest_accruals ADD CONSTRAINT savings_interest_accruals_amount_check CHECK ("amount" > 0);

ALTER TABLE loan_term_rates
  ADD CONSTRAINT chk_loan_rates_duration_months
  CHECK (duration_months >= 1 AND duration_months <= 12);

ALTER TABLE savings_product_term_rates
  ADD CONSTRAINT chk_savings_rates_duration_months
  CHECK (duration_months >= 1 AND duration_months <= 12);

ALTER TABLE e_ajo_groups
  ADD CONSTRAINT chk_eajo_groups_duration_months
  CHECK (duration_months IN (4, 6, 12));

-- 5. Slot Boundaries
ALTER TABLE e_ajo_members
  ADD CONSTRAINT chk_eajo_members_slot_positive
  CHECK (slot_number >= 1);

ALTER TABLE e_ajo_slot_policies
  ADD CONSTRAINT chk_eajo_slot_policies_slot_positive
  CHECK (slot_number >= 1);

-- 6. Member settlement (P3-11, migration 20261203150000_p3_11_member_settlement)
ALTER TABLE disbursements ADD CONSTRAINT disbursements_bank_account_required
  CHECK ("bankAccountId" IS NOT NULL OR purpose = 'MEMBER_SETTLEMENT');
ALTER TABLE settlement_payees ADD CONSTRAINT settlement_payees_percentage_range
  CHECK (percentage > 0 AND percentage <= 100);
ALTER TABLE settlement_payees ADD CONSTRAINT settlement_payees_amount_non_negative
  CHECK (amount IS NULL OR amount >= 0);
ALTER TABLE member_settlement_cases ADD CONSTRAINT member_settlement_cases_net_non_negative
  CHECK ("netAmount" IS NULL OR "netAmount" >= 0);
CREATE UNIQUE INDEX member_settlement_cases_one_per_member
  ON member_settlement_cases ("memberId") WHERE status <> 'CANCELLED';
```

---

## 5. Traceability Matrix (§2 Policies → Schema & Domain Services)

| Policy Ref | Business Rule / Formula | Owning Data Model(s) | Key Fields / Columns | Implementing Domain Service |
|---|---|---|---|---|
| **§2.1** | Standalone limit = `2 × savings` | `Savings`, `Loan`, `GuaranteeReservation` | `Savings.targetAmount`, `Loan.approvedAmount` | `lib/domain/capacity.ts` |
| **§2.1** | Guarantor capacity reservation | `GuaranteeRequest`, `GuaranteeReservation` | `reservedAmount`, `status` | `lib/services/guarantees.service.ts` |
| **§2.1** | Own-savings lock (`FULL` mode D-02) | `SocietySetting`, `Savings`, `Loan` | Derived query check inside locked transaction | `lib/domain/capacity.ts` |
| **§2.2** | Daily loan penalty & cap clamping | `Loan`, `LoanInstalment`, `LoanPenaltyAccrual` | `latePenaltyDailyPercent`, `penaltyCapValue`, `penaltiesAssessedNet` | `lib/jobs/penalties.job.ts`, `lib/services/lateness.service.ts` |
| **§2.3** | E-ajo daily late penalty | `EAjoMember`, `EAjoContributionPeriod`, `EAjoPenaltyAccrual` | `latePenaltyDailyPercent`, `penaltyCapValue` | `lib/jobs/penalties.job.ts`, `lib/services/lateness.service.ts` |
| **§2.4** | Recovery case workflow & waterfall | `RecoveryCase`, `RecoveryAction`, `JournalEntry` | `status`, `noticeDeadlineDate`, `recoveredFrom*` | `lib/services/recovery.service.ts` |
| **§2.5** | Savings lot interest & linear accrual | `SavingsLot`, `SavingsInterestAccrual` | `lotPrincipal`, `termRatePercent`, `valueDate` | `lib/domain/savings-interest.ts`, `lib/jobs/savings-accrual.job.ts` |
| **§2.5** | Regular savings period forfeiture | `SavingsPeriod`, `SavingsLot` | `interestForfeited`, `SavingsLot.interestBearing` | `lib/domain/savings-interest.ts` (`evaluatePeriodForfeiture`), `lib/services/savings.service.ts`, `lib/jobs/savings-forfeiture.job.ts` (P3-06 wires it into `recalculateLateness`) |
| **§2.6** | Africa/Lagos calendar clamping | All schedule models | `@db.Date` fields | `lib/domain/dates.ts` (`addMonthsClamped`) |
| **§2.7** | Guarantor consent & offer re-consent | `GuaranteeRequest`, `StoredFile` | `termsVersion`, `consentedAt`, `status` | `lib/services/guarantees.service.ts` |
| **§2.8** | E-ajo early-slot penalty & advance | `EAjoGroup`, `EAjoSlotPolicy`, `EAjoMember`, `EAjoPayout` | `advanceAmount`, `earlySlotPenalty`, `netPayout` | `lib/domain/eajo-payout.ts` |
| **§2.9** | Flat monthly loan schedule | `Loan`, `LoanInstalment` | `monthlyInterestRatePercent`, `principalDue`, `interestDue` | `lib/domain/loan-schedule.ts` |
| **§2.10** | Payment value date & review shield | `PaymentSubmission`, `PaymentAllocation` | `paidOn`, `valueDate`, `shieldedUntil` | `lib/services/payments.service.ts`, `lib/services/lateness.service.ts` |
| **§2.10** | Reversal cascade & shortfall | `Payment`, `PaymentAllocation`, `JournalEntry`, `CapacityBreachAlert`, `ManualCorrectionTask` | `status = REVERSED`, `reversedAt`, `JournalLine` | `lib/services/reversal.service.ts`, `lib/services/disbursement-reversal.service.ts` |
| **§2.11** | Wallet allocation priority & hold | `WalletWithdrawal`, `JournalLine` | `status IN (REQUESTED, APPROVED)` holds, `LedgerAccountType` | `lib/services/wallet.service.ts`, `lib/services/withdrawal.service.ts` (P3-08) |
| **§2.12** | Immutable 22-account ledger | `JournalEntry`, `JournalLine` | `accountType`, `debit`, `credit`, `idempotencyKey` | `lib/services/ledger.service.ts` |
| **§2.13** | Member settlement (death/exit) | `MemberSettlementCase`, `SettlementPayee` | `status`, `effectiveDate`, `percentageShare` | `lib/services/settlement.service.ts` |

---

## 6. Database Migration Strategy: Forward Migrations (OQ-09 resolved)

The re-baseline proposed here (A-24) was **not** done: the schema was reshaped with forward migrations from P2-01
on, and the owner confirmed forward migrations for P5-04 (OQ-09, 2026-12-07) because every deployment, previews
included, runs `prisma migrate deploy` and a re-baseline would need each deployed database reset by hand.

Rules (CLAUDE.md "Database migrations"): a pushed migration is never renamed, edited or deleted; mistakes are fixed
with a new migration; SQL is written to be re-runnable; a fresh database must deploy every migration and leave an
empty `prisma migrate diff`. Legacy tables are archived (moved to `legacy_archive`), not dropped (§3.12).

---

## 7. Open Questions Cross-Reference

Items requiring explicit owner or accountant signoff prior to P2-01 execution are documented in:
👉 [docs/decisions/open-questions.md](file:///c:/Users/olale/Documents/MyWorks/vyraxity/crystal-kairos/docs/decisions/open-questions.md)

- **OQ-01:** Final Chart of Accounts Sign-off (Accountant)
- **OQ-02:** Timing of Monthly Savings Interest Recognition
- **OQ-03:** Loan Application Fee Refundability
- **OQ-04:** Partial Early Loan Settlement Scope
- **OQ-05:** Own-Savings Lien Mode Evolution
- **OQ-06:** E-Ajo Slot Assignment & Multi-Member Slots
- **OQ-07:** Cancellation of Participant Prior to Payout
- **OQ-08:** Authority for Overriding Duplicate Phone or Bank Account
- **OQ-09:** Re-baseline of Database Migrations vs Forward Migrations — resolved: forward migrations (P5-04)
- **OQ-38:** What the pre-launch import brings in (P5-04)
