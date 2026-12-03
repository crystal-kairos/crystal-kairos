/** Message safe to store on a `JobRun`: one line, clipped, emails and long digit runs masked. */
export function safeErrorSummary(error: unknown): string {
  const raw = error instanceof Error ? `${(error as { code?: string }).code ?? error.name}: ${error.message}` : String(error)
  return raw
    .replace(/\s+/g, ' ')
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[email]')
    .replace(/\d{6,}/g, '[number]')
    .slice(0, 500)
}
