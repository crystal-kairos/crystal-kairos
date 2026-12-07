/**
 * Ledger reconciliation report (P5-04). Read-only.
 *
 *   pnpm reconcile:ledger                                   # trial balance + journal checks
 *   pnpm reconcile:ledger --source ledger-book-2026 --balances <balances.csv>
 *                                                           # + source file vs imported opening balances
 *
 * Exit code 1 when the journal does not balance or the import differs from the source file.
 * Run it after an import, and before/after each release (docs/operations/member-import.md).
 */
import fs from 'node:fs'
import { prisma } from '../lib/prisma'
import { Prisma } from '../generated/prisma/client'
import { LedgerAccountType } from '../generated/prisma/enums'
import { reconcileImport } from '../lib/services/member-import.service'
import { parseArgs, resolveImportFile } from './import-members'

type Db = typeof prisma

export interface TrialBalanceRow {
  accountType: LedgerAccountType
  debit: string
  credit: string
  /** debit − credit (positive = debit balance). */
  net: string
}

export async function buildTrialBalance(db: Db = prisma) {
  const rows = await db.journalLine.groupBy({ by: ['accountType'], _sum: { debit: true, credit: true } })
  const zero = new Prisma.Decimal(0)
  const trial: TrialBalanceRow[] = rows
    .map((r) => {
      const debit = r._sum.debit ?? zero
      const credit = r._sum.credit ?? zero
      return { accountType: r.accountType, debit: debit.toFixed(2), credit: credit.toFixed(2), net: debit.minus(credit).toFixed(2) }
    })
    .sort((a, b) => a.accountType.localeCompare(b.accountType))
  const totalDebit = rows.reduce((acc, r) => acc.plus(r._sum.debit ?? zero), zero)
  const totalCredit = rows.reduce((acc, r) => acc.plus(r._sum.credit ?? zero), zero)
  const unbalancedEntries = await db.$queryRaw<Array<{ id: string }>>`
    SELECT "journalEntryId" AS id FROM "journal_lines"
    GROUP BY "journalEntryId" HAVING SUM("debit") <> SUM("credit")
  `
  const opening = trial.find((t) => t.accountType === LedgerAccountType.OPENING_BALANCE_EQUITY)
  return {
    trial,
    totalDebit: totalDebit.toFixed(2),
    totalCredit: totalCredit.toFixed(2),
    balanced: totalDebit.equals(totalCredit) && unbalancedEntries.length === 0,
    unbalancedEntryIds: unbalancedEntries.map((e) => e.id),
    /** Debit balance here is the member money taken on at import that the opening cash entry must cover. */
    openingBalanceEquityNet: opening?.net ?? '0.00',
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const tb = await buildTrialBalance()
  console.log('Trial balance (all journal lines):')
  for (const r of tb.trial) console.log(`  ${r.accountType.padEnd(34)} Dr ${r.debit.padStart(16)}  Cr ${r.credit.padStart(16)}  net ${r.net.padStart(16)}`)
  console.log(`  ${'TOTAL'.padEnd(34)} Dr ${tb.totalDebit.padStart(16)}  Cr ${tb.totalCredit.padStart(16)}`)
  console.log(tb.balanced ? 'Journal balances: every entry has equal debits and credits.' : `UNBALANCED entries: ${tb.unbalancedEntryIds.join(', ')}`)
  console.log(`OPENING_BALANCE_EQUITY net (Dr − Cr): ${tb.openingBalanceEquityNet}`)
  let ok = tb.balanced

  const source = typeof args.source === 'string' ? args.source : undefined
  if (source) {
    const balancesPath = typeof args.balances === 'string' ? args.balances : undefined
    const balancesCsv = balancesPath ? fs.readFileSync(resolveImportFile(balancesPath), 'utf8') : null
    const rec = await reconcileImport({ sourceSystem: source, balancesCsv })
    console.log(`\nImport "${source}": source totals ${JSON.stringify(rec.sourceTotals)}; imported totals ${JSON.stringify(rec.importedTotals)}`)
    for (const d of rec.differences) console.log(`  ${d.sourceRowId}: ${d.issue} (expected ${d.expected ?? '-'}, posted ${d.posted ?? '-'})`)
    console.log(rec.matches ? 'The ledger matches the source file.' : 'The ledger DIFFERS from the source file (each difference is listed above).')
    ok = ok && rec.matches
  }
  return ok ? 0 : 1
}

const isDirectExecution = process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/reconcile-ledger.ts')
if (isDirectExecution) {
  main()
    .then((code) => {
      process.exitCode = code
    })
    .catch((err) => {
      console.error(err)
      process.exitCode = 1
    })
    .finally(() => prisma.$disconnect())
}
