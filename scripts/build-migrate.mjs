// P5-05: the build applies pending migrations (`prisma migrate deploy`) unless
// SKIP_BUILD_MIGRATIONS=1. Production can set it to separate schema migration from the app
// deploy: migrations then run first through the manual "Migrate production database" workflow
// (.github/workflows/migrate-production.yml). Preview deployments keep migrating on build.
import { spawnSync } from 'node:child_process'

if (process.env.SKIP_BUILD_MIGRATIONS === '1') {
  console.log('[build] SKIP_BUILD_MIGRATIONS=1: not applying migrations. Checking the database is up to date...')
  const status = spawnSync('pnpm', ['exec', 'prisma', 'migrate', 'status'], { stdio: 'inherit' })
  if (status.status !== 0) {
    console.error('[build] The database has pending or failed migrations. Run the "Migrate production database" workflow first.')
    process.exit(1)
  }
  process.exit(0)
}

const res = spawnSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { stdio: 'inherit' })
process.exit(res.status ?? 1)
