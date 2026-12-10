/**
 * P5-05 release check: verifies the environment this command runs with against the production
 * inventory (`lib/config/env-inventory.ts`). Prints names and problems only, never values.
 *
 *   vercel env pull .env.production.local --environment=production   # on a trusted machine
 *   pnpm env:check --file .env.production.local
 *
 * Exit code 1 when a required variable is missing or invalid, or a forbidden one is set.
 */
import { readFileSync } from 'node:fs'
import { parse } from 'dotenv'
import { checkEnvironmentInventory, ENV_INVENTORY, type EnvSource } from '../lib/config/env-inventory'

function loadSource(): { source: EnvSource; label: string } {
  const idx = process.argv.indexOf('--file')
  if (idx !== -1 && process.argv[idx + 1]) {
    const file = process.argv[idx + 1]
    return { source: parse(readFileSync(file)), label: file }
  }
  return { source: process.env, label: 'the current process environment' }
}

const { source, label } = loadSource()
const result = checkEnvironmentInventory(source)

console.log(`Checking ${ENV_INVENTORY.length} variables in ${label}`)
for (const name of result.missing) console.log(`  MISSING      ${name}`)
for (const line of result.invalid) console.log(`  INVALID      ${line}`)
for (const line of result.forbidden) console.log(`  FORBIDDEN    ${line}`)
for (const name of result.missingRecommended) console.log(`  RECOMMENDED  ${name} is not set`)
console.log(result.ok ? 'OK: the environment is complete.' : 'NOT READY: fix the lines above before releasing.')
process.exit(result.ok ? 0 : 1)
