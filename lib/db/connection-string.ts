/**
 * `pg` (pg-connection-string v2) treats `sslmode=prefer|require|verify-ca` as `verify-full` and
 * prints a deprecation "SECURITY WARNING" for every new connection, which floods the server logs.
 * Writing `verify-full` keeps exactly today's behaviour (encrypted, certificate and host verified)
 * and silences the warning. A URL that opted into libpq semantics (`uselibpqcompat=true`) or uses
 * any other mode (`disable`, `no-verify`, `verify-full`) is returned unchanged.
 */
export function normaliseSslMode(connectionString: string): string {
  if (/[?&]uselibpqcompat=true(?:&|#|$)/i.test(connectionString)) return connectionString
  return connectionString.replace(
    /([?&])sslmode=(prefer|require|verify-ca)(?=&|#|$)/i,
    '$1sslmode=verify-full',
  )
}
