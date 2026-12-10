/**
 * Account and security notices (P4-02). Best-effort (`notify` never throws) and sent after the
 * change is stored. Links point to the security page (any role) or the member dashboard.
 */
import { NotificationEventType } from '@/generated/prisma/enums'
import { notify } from '@/features/notification/notification.service'

export type SecurityNoticeKind =
  | 'MFA_ENROLLED'
  | 'MFA_RESET'
  | 'ACCOUNT_LOCKED'
  | 'ACCOUNT_UNLOCKED'
  | 'MEMBER_DEACTIVATED'
  | 'MEMBER_REACTIVATED'
  | 'SIGNED_OUT_EVERYWHERE'

const NOT_YOU = 'If this was not you, contact the society straight away.'

const CONTENT: Record<SecurityNoticeKind, { title: string; message: (extra?: { until?: Date }) => string }> = {
  MFA_ENROLLED: {
    title: 'Two-step verification turned on',
    message: () => `Two-step verification was set up on your account with a new authenticator app. ${NOT_YOU}`,
  },
  MFA_RESET: {
    title: 'Two-step verification was reset',
    message: () =>
      `A staff member reset two-step verification on your account. You will be asked to set it up again when you next sign in. ${NOT_YOU}`,
  },
  ACCOUNT_LOCKED: {
    title: 'Sign-in temporarily locked',
    message: (extra) =>
      'Your account was locked after several wrong sign-in attempts' +
      (extra?.until ? ` until ${extra.until.toISOString().replace('T', ' ').slice(0, 16)} UTC` : '') +
      `. ${NOT_YOU}`,
  },
  ACCOUNT_UNLOCKED: {
    title: 'Account unlocked',
    message: () => `A staff member unlocked your account; you can sign in again. ${NOT_YOU}`,
  },
  MEMBER_DEACTIVATED: {
    title: 'Your account was deactivated',
    message: () => 'Your Crystal Kairos account was deactivated and you can no longer sign in. Contact the society if you have questions.',
  },
  MEMBER_REACTIVATED: {
    title: 'Your account is active again',
    message: () => 'Your Crystal Kairos account was reactivated. You can sign in again.',
  },
  SIGNED_OUT_EVERYWHERE: {
    title: 'You were signed out on all devices',
    message: () =>
      'The society signed you out of Crystal Kairos on every device and removed your trusted devices, to protect your account. ' +
      'Sign in again to continue. If you did not expect this, contact the society straight away.',
  },
}

export async function notifySecurityEvent(
  userId: string,
  kind: SecurityNoticeKind,
  options: { actorId?: string | null; until?: Date; dedupeKey?: string } = {},
) {
  const content = CONTENT[kind]
  await notify({
    event: NotificationEventType[kind],
    recipientIds: [userId],
    title: content.title,
    message: content.message({ until: options.until }),
    link: kind === 'MEMBER_REACTIVATED' ? { member: '' } : { account: '/security' },
    dedupeKey: options.dedupeKey,
    triggeredBy: options.actorId ?? null,
  })
}
