/**
 * Pre-launch member import (P5-04). Dry run by default; see docs/operations/member-import.md.
 *
 *   pnpm import:members --source ledger-book-2026 --members <members.csv> [--balances <balances.csv>] [--report <report.json>]
 *   pnpm import:members ... --apply --approve <hash from the dry run> --owner-email <owner email>
 *   pnpm import:members --source ledger-book-2026 --send-activation --owner-email <owner email>
 *
 * Files are read from IMPORT_SOURCE_PATH when a relative path is given. Files inside the project
 * folder are refused unless they are under the git-ignored `.import/` folder, so financial exports
 * never end up in `public/` or in Git.
 */
import fs from 'node:fs'
import path from 'node:path'
import { prisma } from '../lib/prisma'
import { UserRole } from '../generated/prisma/enums'
import {
  applyMemberImport,
  planMemberImport,
  sendImportActivationEmails,
  toPrintableReport,
} from '../lib/services/member-import.service'

type Args = Record<string, string | true>

export function parseArgs(argv: string[]): Args {
  const out: Args = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) throw new Error(`Unexpected argument "${a}".`)
    const key = a.slice(2)
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) out[key] = true
    else {
      out[key] = next
      i++
    }
  }
  return out
}

/** Resolves an input file and refuses locations that could publish or commit it. */
export function resolveImportFile(file: string, projectRoot = process.cwd(), base = process.env.IMPORT_SOURCE_PATH): string {
  const resolved = path.resolve(base && !path.isAbsolute(file) ? path.join(base, file) : file)
  const root = path.resolve(projectRoot)
  const rel = path.relative(root, resolved)
  const insideProject = rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
  if (insideProject && !rel.split(path.sep)[0].startsWith('.import')) {
    throw new Error(
      `Refusing ${resolved}: keep import files outside the project folder (or under the git-ignored .import/ folder), never in public/ or Git.`,
    )
  }
  if (!fs.existsSync(resolved)) throw new Error(`File not found: ${resolved}`)
  return resolved
}

const str = (args: Args, key: string): string | undefined => (typeof args[key] === 'string' ? (args[key] as string) : undefined)

async function ownerIdFor(email: string | undefined): Promise<string> {
  if (!email) throw new Error('--owner-email is required (the OWNER who approves the import).')
  const owner = await prisma.user.findUnique({ where: { email: email.trim().toLowerCase() }, select: { id: true, role: true } })
  if (!owner || owner.role !== UserRole.OWNER) throw new Error(`${email} is not the OWNER account.`)
  return owner.id
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const sourceSystem = str(args, 'source')
  if (!sourceSystem) throw new Error('--source <label> is required (e.g. ledger-book-2026).')

  if (args['send-activation']) {
    const ownerId = await ownerIdFor(str(args, 'owner-email'))
    const res = await sendImportActivationEmails({ sourceSystem, ownerId })
    console.log(`Activation emails: ${res.sent} sent, ${res.skipped} skipped (already active or deactivated), ${res.failed} failed.`)
    return res.failed > 0 ? 1 : 0
  }

  const membersPath = str(args, 'members')
  if (!membersPath) throw new Error('--members <file.csv> is required.')
  const membersCsv = fs.readFileSync(resolveImportFile(membersPath), 'utf8')
  const balancesPath = str(args, 'balances')
  const balancesCsv = balancesPath ? fs.readFileSync(resolveImportFile(balancesPath), 'utf8') : null
  const input = { sourceSystem, membersCsv, balancesCsv }

  if (!args.apply) {
    const plan = await planMemberImport(input)
    const report = toPrintableReport(plan)
    const reportPath = str(args, 'report')
    if (reportPath) {
      fs.writeFileSync(path.resolve(reportPath), JSON.stringify(report, null, 2), { mode: 0o600 })
      console.log(`Report written to ${path.resolve(reportPath)}`)
    }
    console.log(`DRY RUN — nothing was written. Source: ${plan.sourceSystem}`)
    console.log(`Members:  ${plan.members.rows} rows, ${plan.members.toCreate} to create, ${plan.members.alreadyImported} already imported, ${plan.members.invalid} with issues`)
    console.log(`Balances: ${plan.balances.rows} rows, ${plan.balances.toPost} to post, ${plan.balances.alreadyImported} already imported, ${plan.balances.invalid} with issues`)
    console.log(`Source totals:          ${JSON.stringify(plan.sourceTotals)}`)
    console.log(`To post in this run:    ${JSON.stringify(plan.toPostTotals)}`)
    console.log(`Posted by earlier runs: ${JSON.stringify(plan.alreadyImportedTotals)}`)
    if (plan.issues.length > 0) {
      console.log(`\n${plan.issues.length} issue(s) — fix them in the source files and run the dry run again:`)
      for (const i of plan.issues) console.log(`  [${i.file} line ${i.line ?? '-'}${i.sourceRowId ? ` ${i.sourceRowId}` : ''}] ${i.code}: ${i.message}`)
      return 1
    }
    console.log(`\nNo issues. To apply exactly these files, the OWNER runs the same command with:`)
    console.log(`  --apply --approve ${plan.approvalHash} --owner-email <owner email>`)
    return 0
  }

  const approve = str(args, 'approve')
  if (!approve) throw new Error('--approve <hash> is required with --apply (the hash printed by the dry run).')
  const ownerId = await ownerIdFor(str(args, 'owner-email'))
  const result = await applyMemberImport({ ...input, approvalHash: approve, ownerId })
  console.log(`APPLIED. Batch: ${result.batchId ?? '(nothing new to import)'}`)
  console.log(`Members created: ${result.membersCreated}; opening balances posted: ${result.balancesPosted}`)
  console.log(`Source totals: ${JSON.stringify(result.reconciliation.sourceTotals)}; imported totals: ${JSON.stringify(result.reconciliation.importedTotals)}`)
  if (!result.reconciliation.matches) {
    console.log('Differences between the file and the ledger:')
    for (const d of result.reconciliation.differences) console.log(`  ${d.sourceRowId}: ${d.issue} (expected ${d.expected ?? '-'}, posted ${d.posted ?? '-'})`)
    return 1
  }
  console.log('Reconciliation: the ledger matches the source file.')
  return 0
}

const isDirectExecution = process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/import-members.ts')
if (isDirectExecution) {
  main()
    .then((code) => {
      process.exitCode = code
    })
    .catch((err) => {
      console.error(err instanceof Error ? `${(err as { code?: string }).code ?? 'ERROR'}: ${err.message}` : err)
      process.exitCode = 1
    })
    .finally(() => prisma.$disconnect())
}
