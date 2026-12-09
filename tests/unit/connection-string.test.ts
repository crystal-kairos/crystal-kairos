import { createRequire } from 'node:module'
import { describe, expect, it, vi } from 'vitest'
import { normaliseSslMode } from '@/lib/db/connection-string'

// The parser pg itself uses (pg-connection-string is a dependency of pg, not of the app).
const fromAdapter = createRequire(createRequire(import.meta.url).resolve('@prisma/adapter-pg'))
const fromPg = createRequire(fromAdapter.resolve('pg'))
const { parse } = fromPg('pg-connection-string') as {
  parse: (url: string) => { ssl?: unknown; password?: string }
}

describe('normaliseSslMode', () => {
  const base = 'postgresql://user:p%40ss@db.example.com:5432/app'

  it.each(['require', 'prefer', 'verify-ca', 'REQUIRE'])('rewrites sslmode=%s to verify-full', (mode) => {
    expect(normaliseSslMode(`${base}?sslmode=${mode}`)).toBe(`${base}?sslmode=verify-full`)
    expect(normaliseSslMode(`${base}?pgbouncer=true&sslmode=${mode}&connect_timeout=10`)).toBe(
      `${base}?pgbouncer=true&sslmode=verify-full&connect_timeout=10`,
    )
  })

  it.each([
    `${base}`,
    `${base}?sslmode=disable`,
    `${base}?sslmode=no-verify`,
    `${base}?sslmode=verify-full`,
    `${base}?uselibpqcompat=true&sslmode=require`,
    `${base}?sslmode=required_x`,
  ])('leaves %s unchanged', (url) => {
    expect(normaliseSslMode(url)).toBe(url)
  })

  it('gives pg the same SSL settings as before (verify the certificate and host), without the warning', () => {
    const emitWarning = vi.spyOn(process, 'emitWarning').mockImplementation(() => undefined)
    try {
      const before = parse(`${base}?sslmode=require`)
      expect(emitWarning).toHaveBeenCalledTimes(1)
      emitWarning.mockClear()

      const after = parse(normaliseSslMode(`${base}?sslmode=require`))
      expect(emitWarning).not.toHaveBeenCalled()
      expect(after.ssl).toEqual(before.ssl)
      expect(after.password).toBe('p@ss')
    } finally {
      emitWarning.mockRestore()
    }
  })
})
