/**
 * System email templates (P4-03). These are the code defaults; the first time an administrator
 * opens the template list they are stored as system templates (`systemKey`), which can be edited
 * (each save is a new revision) but never deleted. Until a system template is stored, the code
 * default below is what gets sent.
 *
 * Replaces the earlier React Email components (`templates/system/*.tsx`, `emails/*`).
 */
import { NotificationEventType } from '@/generated/prisma/enums'
import type { TemplateContent } from '../blocks'
import type { AccountEmailKey } from '../variables'

export type SystemTemplateKey = 'standard' | 'policy-update' | AccountEmailKey

export interface SystemTemplateDefinition {
  key: SystemTemplateKey
  name: string
  description: string
  /** Catalogue event the email is recorded under (account emails keep their membership event). */
  eventType: NotificationEventType | null
  content: TemplateContent
}

export const SYSTEM_TEMPLATES: Record<SystemTemplateKey, SystemTemplateDefinition> = {
  standard: {
    key: 'standard',
    name: 'Standard notification',
    description:
      'Used for every notification email that has no template of its own (payments, loans, e-ajo, wallet, recovery, security…).',
    eventType: null,
    content: {
      subject: '{{title}} – Crystal Kairos',
      previewText: '{{title}}',
      blocks: [
        { type: 'heading', text: '{{title}}' },
        { type: 'paragraph', text: 'Dear {{recipientName}},' },
        { type: 'paragraph', text: '{{message}}' },
        { type: 'button', label: 'Open in Crystal Kairos', url: '{{actionUrl}}' },
        { type: 'divider' },
        { type: 'note', text: 'Crystal Kairos Cooperative Society · {{eventLabel}}. {{inAppNotice}}' },
      ],
    },
  },
  'policy-update': {
    key: 'policy-update',
    name: 'Policy update announcement',
    description:
      'Default template for policy-update announcements sent to members after loan or savings rate and penalty revisions (P4-07).',
    eventType: NotificationEventType.POLICY_UPDATE,
    content: {
      subject: '{{title}} – Crystal Kairos',
      previewText: 'Important cooperative policy and rate update from Crystal Kairos.',
      blocks: [
        { type: 'heading', text: '{{title}}' },
        { type: 'paragraph', text: 'Dear {{recipientName}},' },
        { type: 'paragraph', text: '{{message}}' },
        { type: 'button', label: 'Open in Crystal Kairos', url: '{{actionUrl}}' },
        { type: 'divider' },
        {
          type: 'note',
          text: 'Crystal Kairos Cooperative Society · {{eventLabel}}. Existing active loan contracts and ongoing savings subscriptions keep their original terms. {{inAppNotice}}',
        },
      ],
    },
  },
  'member-application-received': {
    key: 'member-application-received',
    name: 'Membership application received',
    description: 'Sent to an applicant right after they register.',
    eventType: NotificationEventType.MEMBER_REGISTERED,
    content: {
      subject: 'Your Application Has Been Received – Crystal Kairos',
      previewText: 'We have received your membership application.',
      blocks: [
        { type: 'heading', text: 'Application received' },
        { type: 'paragraph', text: 'Dear {{memberName}},' },
        {
          type: 'paragraph',
          text:
            'Thank you for applying to join Crystal Kairos. Your application submitted on **{{applicationDate}}** has been received and is being reviewed.',
        },
        { type: 'paragraph', text: 'We will let you know by email as soon as a decision has been made.' },
        { type: 'button', label: 'Visit the portal', url: '{{appUrl}}' },
        { type: 'divider' },
        { type: 'note', text: 'Crystal Kairos Ventures Cooperative Society' },
      ],
    },
  },
  'membership-approved': {
    key: 'membership-approved',
    name: 'Membership approved',
    description: 'Sent when staff approve an application. Contains the set-password link.',
    eventType: NotificationEventType.MEMBERSHIP_APPROVED,
    content: {
      subject: 'Your Application Has Been Approved – Crystal Kairos',
      previewText: 'Welcome to Crystal Kairos, {{memberName}}! Your membership has been approved.',
      blocks: [
        { type: 'heading', text: 'Welcome to the Cooperative, {{memberName}}!' },
        {
          type: 'paragraph',
          text:
            'We are pleased to inform you that your membership application has been approved. You are now part of a community dedicated to financial growth and stability.',
        },
        { type: 'paragraph', text: 'Membership number: **{{membershipNumber}}**\nTier: **{{tier}}**\nSign-in email: **{{email}}**' },
        { type: 'paragraph', text: 'To start, set your password with the button below. The link expires in 24 hours.' },
        { type: 'button', label: 'Set your password', url: '{{setPasswordUrl}}' },
        { type: 'divider' },
        {
          type: 'note',
          text: 'If you did not apply for membership, please contact our support team immediately to secure your information.',
        },
      ],
    },
  },
  'membership-rejected': {
    key: 'membership-rejected',
    name: 'Membership not approved',
    description: 'Sent when staff reject an application, with the reason they gave.',
    eventType: NotificationEventType.MEMBERSHIP_REJECTED,
    content: {
      subject: 'Your Application Has Been Rejected – Crystal Kairos',
      previewText: 'An update on your membership application.',
      blocks: [
        { type: 'heading', text: 'Application not approved' },
        { type: 'paragraph', text: 'Dear {{memberName}},' },
        {
          type: 'paragraph',
          text:
            'Thank you for your interest in joining Crystal Kairos Cooperative. After a careful review of your application, we regret to inform you that we are unable to approve your membership at this time.',
        },
        { type: 'paragraph', text: '**Reason:**\n{{reason}}' },
        { type: 'paragraph', text: 'You are welcome to reapply once the requirements are met.' },
        { type: 'button', label: 'Review your application', url: '{{reviewUrl}}' },
        { type: 'note', text: 'Questions? [Contact support]({{supportUrl}}).' },
      ],
    },
  },
  'member-account-created': {
    key: 'member-account-created',
    name: 'Member account created by staff',
    description: 'Sent when staff create a member account directly. Contains the set-password link.',
    eventType: NotificationEventType.CUSTOM,
    content: {
      subject: 'Welcome to Crystal Kairos – Activate Your Account',
      previewText: 'Set your password to activate your account.',
      blocks: [
        { type: 'heading', text: 'Welcome to Crystal Kairos, {{memberName}}!' },
        { type: 'paragraph', text: 'An administrator has created an account for you.' },
        { type: 'paragraph', text: 'Set your password to activate your account. The link expires in 24 hours.' },
        { type: 'button', label: 'Set your password', url: '{{setPasswordUrl}}' },
      ],
    },
  },
  'staff-account-created': {
    key: 'staff-account-created',
    name: 'Staff account created',
    description: 'Sent to a new staff member. Contains the set-password link.',
    eventType: NotificationEventType.CUSTOM,
    content: {
      subject: 'Activate Your Crystal Kairos Staff Account',
      previewText: 'Set your password to activate your staff account.',
      blocks: [
        { type: 'heading', text: 'Welcome to Crystal Kairos, {{staffName}}!' },
        { type: 'paragraph', text: 'A staff account has been created for you.' },
        { type: 'paragraph', text: 'Set your password to activate it. The link expires in 24 hours.' },
        { type: 'button', label: 'Set your password', url: '{{setPasswordUrl}}' },
      ],
    },
  },
}

export const SYSTEM_TEMPLATE_KEYS = Object.keys(SYSTEM_TEMPLATES) as SystemTemplateKey[]

export function isSystemTemplateKey(value: string | null | undefined): value is SystemTemplateKey {
  return !!value && Object.prototype.hasOwnProperty.call(SYSTEM_TEMPLATES, value)
}
