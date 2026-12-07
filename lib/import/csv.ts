/**
 * Minimal RFC 4180 CSV reader for the member import (P5-04). No package: the import format is
 * plain UTF-8 CSV with a header row (docs/operations/member-import.md).
 *
 * - comma separator, `"` quoting, `""` for a quote inside a quoted field;
 * - CRLF or LF line endings; a UTF-8 byte-order mark is ignored;
 * - blank lines are skipped; every record must have exactly as many fields as the header.
 */

export class CsvFormatError extends Error {
  readonly code = 'CSV_FORMAT_ERROR'
  constructor(message: string, readonly line?: number) {
    super(line ? `Line ${line}: ${message}` : message)
  }
}

/** Splits CSV text into records of raw fields, with the 1-based line each record starts on. */
export function parseCsvRecords(text: string): Array<{ line: number; fields: string[] }> {
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const records: Array<{ line: number; fields: string[] }> = []
  let fields: string[] = []
  let field = ''
  let inQuotes = false
  let line = 1
  let recordLine = 1
  let fieldWasQuoted = false

  const endRecord = () => {
    fields.push(field)
    const blank = fields.length === 1 && fields[0] === '' && !fieldWasQuoted
    if (!blank) records.push({ line: recordLine, fields })
    fields = []
    field = ''
    fieldWasQuoted = false
  }

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"'
          i++
        } else {
          inQuotes = false
          const next = input[i + 1]
          if (next !== undefined && next !== ',' && next !== '\n' && next !== '\r') {
            throw new CsvFormatError('unexpected character after a closing quote', line)
          }
        }
      } else {
        if (ch === '\n') line++
        field += ch
      }
      continue
    }
    if (ch === '"') {
      if (field !== '') throw new CsvFormatError('a quote may only start a field', line)
      inQuotes = true
      fieldWasQuoted = true
    } else if (ch === ',') {
      fields.push(field)
      field = ''
      fieldWasQuoted = false
    } else if (ch === '\r') {
      if (input[i + 1] === '\n') i++
      endRecord()
      line++
      recordLine = line
    } else if (ch === '\n') {
      endRecord()
      line++
      recordLine = line
    } else {
      field += ch
    }
  }
  if (inQuotes) throw new CsvFormatError('unterminated quoted field', recordLine)
  if (field !== '' || fields.length > 0 || fieldWasQuoted) endRecord()
  return records
}

/**
 * Parses CSV with a header row into objects keyed by header name (trimmed, lower-cased).
 * Missing required headers, unknown headers and ragged rows are errors.
 */
export function parseCsvWithHeader(
  text: string,
  spec: { required: readonly string[]; optional?: readonly string[] },
): Array<{ line: number; values: Record<string, string> }> {
  const records = parseCsvRecords(text)
  if (records.length === 0) throw new CsvFormatError('the file is empty (a header row is required)')
  const header = records[0].fields.map((h) => h.trim().toLowerCase())
  const known = new Set([...spec.required, ...(spec.optional ?? [])])
  const seen = new Set<string>()
  for (const h of header) {
    if (!known.has(h)) throw new CsvFormatError(`unknown column "${h}"`, records[0].line)
    if (seen.has(h)) throw new CsvFormatError(`duplicate column "${h}"`, records[0].line)
    seen.add(h)
  }
  for (const r of spec.required) {
    if (!seen.has(r)) throw new CsvFormatError(`missing required column "${r}"`, records[0].line)
  }
  return records.slice(1).map((rec) => {
    if (rec.fields.length !== header.length) {
      throw new CsvFormatError(`expected ${header.length} fields, found ${rec.fields.length}`, rec.line)
    }
    const values: Record<string, string> = {}
    header.forEach((h, i) => {
      values[h] = rec.fields[i].trim()
    })
    return { line: rec.line, values }
  })
}
