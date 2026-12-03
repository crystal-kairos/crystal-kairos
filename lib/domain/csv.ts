/**
 * One quoted CSV cell (P3-10 exports). Quotes are doubled, and text a spreadsheet would run as a
 * formula (=, +, -, @, tab, CR at the start) is prefixed with ' — plain numbers such as "-2500.25"
 * are left as they are.
 */
export function csvCell(value: string | null | undefined): string {
  const s = value ?? ''
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s
  return `"${safe.replace(/"/g, '""')}"`
}
