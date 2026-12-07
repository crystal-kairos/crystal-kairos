/**
 * P5-01: the financial-invariant suites write to the database. They refuse to run unless the
 * database is an isolated local test database (guide P5-01: "never run destructive cleanup
 * against a shared DB"). Set `TEST_DATABASE_URL` (or `DATABASE_URL`) to a local database whose
 * name contains "test", e.g. postgresql://postgres:postgres@localhost:5432/crystal_kairos_test.
 */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', 'postgres', 'db'])

export function describeTestDatabase(url = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || ''): {
  ok: boolean
  reason?: string
} {
  if (!url) return { ok: false, reason: 'DATABASE_URL is not set.' }
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return { ok: false, reason: 'DATABASE_URL is not a valid URL.' }
  }
  const dbName = decodeURIComponent(parsed.pathname.replace(/^\//, ''))
  if (!LOCAL_HOSTS.has(parsed.hostname)) {
    return { ok: false, reason: `Refusing to run against a non-local database host (${parsed.hostname}).` }
  }
  if (!/test/i.test(dbName)) {
    return { ok: false, reason: `Refusing to run against a database whose name does not contain "test" (${dbName}).` }
  }
  return { ok: true }
}

/** Throws (failing the suite) when the configured database is not an isolated local test database. */
export function assertIsolatedTestDatabase(): void {
  if (process.env.TEST_DATABASE_URL && process.env.DATABASE_URL && process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL) {
    throw new Error('TEST_DATABASE_URL and DATABASE_URL differ: point DATABASE_URL at the test database for the integration suites.')
  }
  const result = describeTestDatabase()
  if (!result.ok) throw new Error(`Financial-invariant suite: ${result.reason}`)
}
