/**
 * Pure domain helpers for policy-update drafts and member announcements (P4-07, D-09).
 * Client-safe: no Prisma or Node imports so both UI components and unit tests can import directly.
 */

export type PolicyChangeKind = 'LOAN_RATE' | 'SAVINGS_RATE' | 'EAJO_RATE' | 'PENALTY_POLICY'

export interface PolicyChangeEntry {
  kind: PolicyChangeKind
  productOrTerm: string
  oldSummary: string
  newSummary: string
  effectiveFrom: string
  recordedAt: string
}

export const POLICY_NOTICE_LIMITS = {
  titleMin: 3,
  titleMax: 200,
  bodyTextMin: 10,
  bodyTextMax: 4000,
  discardReasonMax: 500,
} as const

export const DEFAULT_POLICY_NOTICE_TITLE = 'Important Policy Update: Terms & Rates Revision'

export const EXISTING_AGREEMENTS_NOTICE =
  'Note: Existing active loan contracts and ongoing savings subscriptions retain their original snapshotted terms and are not affected by these changes.'

const KNOWN_KINDS = new Set<PolicyChangeKind>(['LOAN_RATE', 'SAVINGS_RATE', 'EAJO_RATE', 'PENALTY_POLICY'])

/** Escapes HTML special characters so draft text can never inject executable markup. */
export function escapePolicyHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] as string,
  )
}

/** Human-readable label for a change kind badge. */
export function policyChangeKindLabel(kind: string): string {
  switch (kind) {
    case 'LOAN_RATE':
      return 'Loan terms'
    case 'SAVINGS_RATE':
      return 'Savings rate'
    case 'EAJO_RATE':
      return 'E-ajo policy'
    case 'PENALTY_POLICY':
      return 'Penalty policy'
    default:
      return 'Policy change'
  }
}

/**
 * Safely parses `PolicyUpdateDraft.changes` JSON, accepting both the canonical
 * `{ oldSummary, newSummary }` shape and any legacy `{ old, new }` entries.
 */
export function parsePolicyChanges(raw: unknown): PolicyChangeEntry[] {
  if (!Array.isArray(raw)) return []
  const out: PolicyChangeEntry[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const rawKind = typeof rec.kind === 'string' && KNOWN_KINDS.has(rec.kind as PolicyChangeKind)
      ? (rec.kind as PolicyChangeKind)
      : 'LOAN_RATE'
    const productOrTerm =
      typeof rec.productOrTerm === 'string'
        ? rec.productOrTerm
        : typeof rec.product === 'string'
          ? rec.product
          : 'Policy update'
    const oldSummary =
      typeof rec.oldSummary === 'string'
        ? rec.oldSummary
        : typeof rec.old === 'string'
          ? rec.old
          : 'Previous terms'
    const newSummary =
      typeof rec.newSummary === 'string'
        ? rec.newSummary
        : typeof rec.new === 'string'
          ? rec.new
          : 'Updated terms'
    const effectiveFrom = typeof rec.effectiveFrom === 'string' ? rec.effectiveFrom : ''
    const recordedAt = typeof rec.recordedAt === 'string' ? rec.recordedAt : ''
    out.push({
      kind: rawKind,
      productOrTerm,
      oldSummary,
      newSummary,
      effectiveFrom,
      recordedAt,
    })
  }
  return out
}

/** Formats one policy change as a plain-text bullet line stating what changed and when it takes effect. */
export function formatPolicyChangeLine(change: PolicyChangeEntry): string {
  const effectivePart = change.effectiveFrom ? ` (effective from ${change.effectiveFrom})` : ''
  const isInitial = !change.oldSummary || change.oldSummary.trim().toLowerCase() === 'unconfigured'
  if (isInitial) {
    return `- ${change.productOrTerm}: set to ${change.newSummary}${effectivePart}.`
  }
  return `- ${change.productOrTerm}: revised from ${change.oldSummary} to ${change.newSummary}${effectivePart}.`
}

/**
 * Generates plain-text announcement copy from accumulated rate/penalty changes.
 * Always states what changed, when it takes effect, and that existing agreements are unaffected (D-09).
 */
export function generateDraftBodyText(changes: readonly PolicyChangeEntry[]): string {
  const intro =
    'Please be advised that Crystal Kairos Cooperative management has updated the following terms and rate policies:'
  const footer = `${EXISTING_AGREEMENTS_NOTICE}\n\nWarm regards,\nCrystal Kairos Cooperative Management`

  if (changes.length === 0) {
    return `${intro}\n\n${footer}`
  }

  const lines = changes.map(formatPolicyChangeLine)
  const full = `${intro}\n\n${lines.join('\n')}\n\n${footer}`
  if (full.length <= POLICY_NOTICE_LIMITS.bodyTextMax) {
    return full
  }

  // Gracefully bound very large editing sessions to stay within the notification message limit.
  const kept: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const remaining = lines.length - (i + 1)
    const suffix = remaining > 0 ? `\n- ... and ${remaining} additional rate update${remaining === 1 ? '' : 's'}.` : ''
    const candidate = `${intro}\n\n${[...kept, lines[i]].join('\n')}${suffix}\n\n${footer}`
    if (candidate.length > POLICY_NOTICE_LIMITS.bodyTextMax) {
      const omitted = lines.length - kept.length
      const clipped = `${intro}\n\n${kept.join('\n')}${kept.length > 0 ? '\n' : ''}- ... and ${omitted} additional rate update${omitted === 1 ? '' : 's'}.\n\n${footer}`
      return clipped.slice(0, POLICY_NOTICE_LIMITS.bodyTextMax)
    }
    kept.push(lines[i])
  }
  return full.slice(0, POLICY_NOTICE_LIMITS.bodyTextMax)
}

/**
 * Appends a newly recorded change to a draft that an admin has already edited manually,
 * preserving their custom copy while surfacing the newly added rate change.
 */
export function appendChangeToCustomBodyText(existingBodyText: string, change: PolicyChangeEntry): string {
  const base = existingBodyText.trim()
  const line = formatPolicyChangeLine(change)
  if (!base) {
    return generateDraftBodyText([change])
  }
  const combined = `${base}\n\nAdditional update:\n${line}`
  if (combined.length <= POLICY_NOTICE_LIMITS.bodyTextMax) {
    return combined
  }
  return base.slice(0, POLICY_NOTICE_LIMITS.bodyTextMax)
}

/**
 * Renders plain-text draft copy into strictly escaped HTML for storage in `bodyHtml`
 * (reference/preview). Every character is escaped; no raw tags from product names or edits survive.
 */
export function renderSafeDraftHtml(bodyText: string): string {
  const paragraphs = bodyText
    .replace(/\r\n/g, '\n')
    .trim()
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
    .map((p) => `<p>${escapePolicyHtml(p).replace(/\n/g, '<br/>')}</p>`)
    .join('\n')

  return `<div style="font-family:sans-serif;line-height:1.6;color:#1e293b;">${paragraphs}</div>`
}

/**
 * Resolves the canonical plain-text body for a `PolicyUpdateDraft`, transparently handling any
 * pre-P4-07 draft rows whose `bodyText` column is empty.
 */
export function resolveDraftBodyText(draft: { bodyText?: string | null; changes: unknown }): string {
  const stored = (draft.bodyText ?? '').trim()
  if (stored.length > 0) return stored
  return generateDraftBodyText(parsePolicyChanges(draft.changes))
}

/** Validates editable draft fields (returns normalized values or an error message + field). */
export function validatePolicyDraftInput(input: {
  title: string
  bodyText: string
}):
  | { ok: true; title: string; bodyText: string }
  | { ok: false; field: 'title' | 'bodyText'; error: string } {
  const title = input.title.trim()
  if (title.length < POLICY_NOTICE_LIMITS.titleMin || title.length > POLICY_NOTICE_LIMITS.titleMax) {
    return {
      ok: false,
      field: 'title',
      error: `Title must be ${POLICY_NOTICE_LIMITS.titleMin}–${POLICY_NOTICE_LIMITS.titleMax} characters.`,
    }
  }
  const bodyText = input.bodyText.trim()
  if (bodyText.length < POLICY_NOTICE_LIMITS.bodyTextMin || bodyText.length > POLICY_NOTICE_LIMITS.bodyTextMax) {
    return {
      ok: false,
      field: 'bodyText',
      error: `Announcement text must be ${POLICY_NOTICE_LIMITS.bodyTextMin}–${POLICY_NOTICE_LIMITS.bodyTextMax} characters.`,
    }
  }
  return { ok: true, title, bodyText }
}
