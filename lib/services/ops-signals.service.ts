import { AuditAction, AuditOutcome, recordAuditEvent } from '@/lib/services/audit.service'

/**
 * Operations-health signals (P5-05). A signal is an `AuditEvent` with an `OPS.*` action, no actor
 * and outcome FAILURE, written **outside** any business transaction (on the shared client), so it
 * survives the rollback of the transaction that failed. The owner's System health page and
 * dashboard alert count them (`lib/services/system-health.service.ts`).
 *
 * Signals carry only codes, purposes and counts: never personal data, amounts, account numbers,
 * file names or provider messages (they may echo user input). Recording never throws and never
 * blocks the caller.
 */

export type OpsSignalKind = 'UNBALANCED_JOURNAL' | 'STORAGE_ERROR'

const ACTION_BY_KIND: Record<OpsSignalKind, string> = {
  UNBALANCED_JOURNAL: AuditAction.OPS_UNBALANCED_JOURNAL_BLOCKED,
  STORAGE_ERROR: AuditAction.OPS_STORAGE_ERROR,
}

/** Only these keys reach the audit row; values are trimmed to short strings or numbers. */
const ALLOWED_DETAIL_KEYS = new Set(['code', 'operation', 'purpose', 'sourceType', 'lineCount', 'httpStatus', 'stage'])

export function sanitiseOpsDetails(details: Record<string, unknown>): Record<string, string | number> {
  const out: Record<string, string | number> = {}
  for (const [key, value] of Object.entries(details)) {
    if (!ALLOWED_DETAIL_KEYS.has(key)) continue
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value
    else if (typeof value === 'string') out[key] = value.replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 64)
  }
  return out
}

export function recordOpsSignal(kind: OpsSignalKind, details: Record<string, unknown> = {}): Promise<void> {
  return recordAuditEvent(
    {
      actorId: null,
      action: ACTION_BY_KIND[kind],
      entityType: 'System',
      outcome: AuditOutcome.FAILURE,
      metadata: sanitiseOpsDetails(details),
    },
    // Deliberately not the caller's transaction: the signal must outlive its rollback.
    undefined,
  ).then(
    () => undefined,
    (error: unknown) => {
      console.error('[ops-signal] could not record', kind, error instanceof Error ? error.name : 'error')
    },
  )
}
