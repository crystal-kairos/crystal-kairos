# Near-live dashboard refresh (P4-06)

Authenticated admin and member dashboards, receipt queues, and notification panels update automatically without requiring a manual browser reload.

## Near-live, not instantaneous

Crystal Kairos currently uses **visibility-aware polling** (via Next.js `router.refresh()`), not an always-open WebSocket or paid realtime service. No extra hosting packages or environment variables are needed.

- **Expected latency:** another user's action (for example, a member uploading a receipt or an administrator confirming/rejecting it) typically appears within **15–20 seconds** on an active, visible tab, or immediately when clicking the **Near-live** refresh button in the header.
- **Immediate feedback for the acting user:** receipt submissions, receipt review decisions, and notification read actions apply optimistic UI updates immediately and revert with an error message if the server rejects the request.

## What refreshes and how often

Route policies live in `features/realtime/refresh-policy.ts` (`getRefreshPolicy`) and are driven inside authenticated layouts (`app/admin/layout.tsx` and `app/dashboard/[users]/layout.tsx`) by `components/layout/LiveRefreshController.tsx` and `hooks/useRefreshWhenVisible.ts`.

| Mode | Routes | Base interval | Behaviour |
|---|---|---|---|
| `page` (primary) | `/admin`, `/admin/verification`, `/admin/disbursements`, `/admin/wallet-withdrawals`, `/admin/notifications`, `/dashboard/<id>`, `/dashboard/<id>/notifications`, `/dashboard/<id>/wallet`, `/dashboard/<id>/guarantees`, `/dashboard/<id>/eajo`, `/dashboard/<id>/loans*` (excl. `new`), `/dashboard/<id>/savings*` (excl. `new`) | 15 s | Calls `router.refresh()` to re-render Server Components and header unread count. |
| `page` (secondary) | `/admin/profile-changes`, `/admin/recovery*`, `/admin/reversals`, `/admin/reconciliation/unidentified`, `/admin/reconciliation/bank-postings`, `/admin/settlements*`, `/admin/loans/<id>`, `/admin/eajo/<id>`, `/admin/savings/accounts/<id>` | 20 s | Calls `router.refresh()` at a slightly gentler cadence. |
| `badge-only` | Forms, editors, settings, heavy logs (`/admin/activity`, `/admin/members*`, `/admin/notifications/templates*`, `/admin/settings*`, `/admin/reconciliation`, `/admin/reconciliation/<id>`, `*/new`, `*/edit`, `/dashboard/<id>/profile`, `/dashboard/<id>/banks`) | 30 s | Never calls `router.refresh()`. Polls only `getMyUnreadNotificationCountAction()` (one indexed `COUNT(*)`) so the notification bell stays up to date without disturbing active forms or reloading large tables. |
| `none` | Unauthenticated pages (`/`, `/login`, `/register`, `/security`) and `/dashboard/style-test` | Off | Zero polling. |

## Load and safety guards

To ensure long-open dashboards do not overload PostgreSQL or produce overlapping requests:

1. **Single-flight scheduling:** refreshes use recursive `setTimeout` guarded by in-flight and React transition state, so slow responses never stack overlapping requests.
2. **Visibility and offline stops:** switching away from the tab (`document.visibilityState !== 'visible'`) or going offline clears the timer immediately. Returning to the tab triggers at most one catch-up refresh, subject to a 5-second minimum cooldown (`minGapMs`).
3. **Dialog protection:** automatic `router.refresh()` ticks skip while a modal dialog (`[role="dialog"]`) is open.
4. **Idle backoff and pause:** after 5 minutes without interaction the interval doubles (30–40 s); after 15 minutes it steps down to 60 s; after 60 minutes it pauses (`Paused` in the header) until the user interacts with the page or clicks the header control.
5. **Lightweight dashboard queries:** `getAdminDashboardStats` runs aggregate counts concurrently, `getUserLedgerBalances` uses SQL `groupBy` alongside the journal wallet summary, and the member dashboard bounds recent transactions and receipts (`take: 5`).

## Moving to a realtime provider later

If the cooperative later adopts a realtime service (e.g. Pusher, Ably, Supabase Realtime, or SSE):

1. Implement `RealtimeRefreshAdapter` (`features/realtime/refresh-policy.ts`) using **private, server-authenticated channels** scoped to the signed-in user (`private-user-<id>`) or authorised staff roles (`private-admin-queues`).
2. Send only lightweight invalidation signals (event kind / entity ID) over the channel and trigger `router.refresh()` on receipt — **never publish sensitive member, receipt, bank-account, or payment details to public broadcast channels**.
3. Swap the adapter inside `LiveRefreshController` without changing individual pages or layouts.
