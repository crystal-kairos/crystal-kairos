# Security review (P5-05)

Pre-launch review of the platform's security controls, done on `dev` as of 2026-12-09 (after all
guide waves and fix waves FW1–FW4). Repeat it before launch if more than a month passes, and after
any change to authentication, authorisation, storage or money flows.

Result: the controls below are in place. **Open findings** F-01 … F-11 follow; the ones marked
**launch blocker** are on the launch gate in `release-checklist.md`.

## 1. Controls reviewed

| Area | Control | Evidence |
|---|---|---|
| Authentication | Passwords hashed (bcrypt); set-password links single-use; lockout per account and per address (15 min doubling to 24 h); MFA (TOTP + hashed single-use backup codes) **mandatory for staff**; MFA challenge enforced by proxy and guards; trusted devices (UF-04) revoked on lockout/MFA reset; revocable sessions (`sessionVersion`) | P1-02, P1-07, PR #68, UF-04; `tests/integration/{auth-lockout,mfa,mfa-session-enforcement,sessions,trusted-devices}.test.ts` |
| Step-up | Fresh code required for reversals, recovery execution and write-off, withdrawals request/approval, settlement approval, bank postings, MFA reset, permission changes | `lib/authz/step-up.ts` |
| Authorisation | Every server action/query calls a guard; 32 fine-grained permissions granted by the OWNER; staff are never members (D-15); member data only to its owner or permitted staff; no ids/amounts/status trusted from the browser | `lib/authz/guards.ts`; `tests/integration/authorization/*`, e2e permission-denial suite (all 32 permissions) |
| Dual control | Approve vs disburse, notice vs execution, approve vs pay, large reversals — different staff; `SINGLE_OPERATOR` flag when the owner acts alone | `enforceDualControl` |
| Money integrity | Append-only balanced journal, idempotency keys, conditional state transitions, member locks, reversals instead of edits; invariants library and CI check | P2-02, P5-01; `pnpm invariants:check` |
| Files | Server-side type/size/magic-byte validation; private Cloudinary delivery; served through permission-checked routes with `no-store`; staff views access-logged (P5-05) | `lib/storage/*` |
| Secrets | Server-only; `NEXT_PUBLIC_*` secrets refused at runtime and by `pnpm env:check`; inventory and rotation procedure | `lib/env.ts`, `lib/config/env-inventory.ts`, `environment.md` |
| Scheduler endpoint | Bearer secret ≥ 32 chars compared in constant time; no caller-chosen dates/members | `app/api/cron/run` |
| Webhooks | Resend webhooks signature-verified | `app/api/webhooks/resend` |
| Transport / headers | HTTPS (Vercel); P5-05 adds HSTS, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, no `X-Powered-By` | `lib/config/security-headers.ts`, `next.config.ts` |
| Audit | Immutable audit events for every significant action, with actor, outcome and redacted metadata; read/auth/mutation classes | P2-06, UF-03 |
| Monitoring | Owner System health: failed jobs, email failures, repeated rejections, refused unbalanced postings, storage failures, sign-in anomalies, production config | P5-05, `incident-response.md` |
| Rate limits | Registration bank lookups (per IP and email), signed-in bank lookups, receipt uploads | UF-02, UF-13, P1-06 |
| Dependencies | Lockfile committed; `pnpm audit` to be run at release (checklist) | |

## 2. Open findings

| # | Finding | Risk | Proposed fix | Status |
|---|---|---|---|---|
| F-01 | ~~No admin screens for resetting MFA, unlocking, deactivating or signing out another user.~~ **Resolved** in `fix/account-security-controls`: "Account security" panel on the member page (OWNER or `MEMBERS_APPROVE`) and on the owner-only staff page `/admin/settings/staff/<id>`; reset MFA, unlock, deactivate, reactivate, and OWNER-only "sign out everywhere". Each needs a written reason (10–500 characters) and step-up, is re-checked on the server under the user's lock and is audited with the reason (`AUTH.MFA_RESET`, `AUTH.ACCOUNT_UNLOCKED`, `AUTH.SIGNED_OUT_BY_OWNER`, `MEMBER.DEACTIVATED`/`REACTIVATED`). Staff accounts: OWNER only; nobody acts on their own account; the owner account cannot be deactivated (also enforced in the older `deactivateUserAction`). | — | — | Resolved |
| F-02 | `PAYSTACK_SECRET_KEY` unset ⇒ the bank provider silently uses a **mock resolver** that accepts made-up accounts (also under `NODE_ENV=production`, which the e2e suite relies on). | High if misconfigured | Mitigated: `pnpm env:check` fails and System health flags it. Later: an explicit `BANK_PROVIDER_MODE=mock` switch for e2e, refuse the mock otherwise | Mitigated; follow-up optional |
| F-03 | `AUTH.SIGN_IN_FAILURE` / `AUTH.LOCKOUT` audit rows store the **email address** typed at sign-in in metadata (against the "no emails in metadata" rule). | Low (staff-only log) | Store a hash of the normalised email instead (still groups attempts per address) | Open |
| F-04 | **No privacy policy / terms pages**; registration records consent to notice version `v1.0` that does not exist yet. Imported members have no consent record. | Legal | Counsel supplies the texts; public pages linked from the landing footer and registration; version constant tied to the published text; consent prompt on first sign-in for imported members | **Launch blocker** (owner, 2026-12-09) |
| F-05 | Consent-evidence PDF upload failure records placeholder `mock-cloudinary-…` evidence instead of failing (CLAUDE.md known issue). | Medium: a consent without evidence | Fail the decision, or retry the upload later and flag the record | **Decision before launch** |
| F-06 | "Revoke all sessions" also signs out the current session, although the page says "all other sessions" (known issue). | Low (usability) | Keep the current session or change the wording | Open |
| F-07 | No Content-Security-Policy. | Low–medium (defence in depth against XSS) | Nonce-based CSP (Next.js guide `content-security-policy.md`) in its own PR with a browser test pass | Open |
| F-08 | `pnpm invariants:check` prints member phone/account numbers and staff emails in violations; `pnpm reconcile:ledger --balances` prints import row ids. | Medium if run in CI logs | Documented: run only on trusted machines, never in GitHub Actions against production (`migrate-production.yml` deliberately does not) | Mitigated by procedure |
| F-09 | `legacy_archive` schema holds the pre-P5-04 prototype tables (may contain test/personal data). | Low | `DROP SCHEMA legacy_archive` after launch (owner decision, P5-04) | Owner decision |
| F-10 | MFA reset for the **OWNER** has no in-app path (single owner by design). | Medium (lock-out of the only owner) | Owner keeps backup codes sealed offline; documented break-glass procedure with the developer (`incident-response.md` §4) | Procedure |
| F-11 | No external error tracking; server exceptions are only in Vercel logs (retention per plan). | Low | Owner decision 2026-12-09: in-app health only; Sentry possible later in its own PR with redaction | Accepted |

## 3. Review checklist for later reviews

- [ ] Every new server action/route calls a guard; new money actions are idempotent, locked, audited
      and covered by an invariant rule.
- [ ] New sensitive actions require step-up; new two-person flows call `enforceDualControl`.
- [ ] New uploads use `uploadStoredFile` (private) and are served through a permission-checked route.
- [ ] No personal data in audit metadata, notifications sent to staff, health alerts or logs.
- [ ] New environment variables are added to `lib/config/env-inventory.ts` and `environment.md`.
- [ ] `pnpm audit --prod` has no high/critical advisories without a recorded decision.
- [ ] Permission matrix (Settings → Permissions) reviewed: each staff member has only what their job
      needs; leavers deactivated.
