import { describe, expect, it } from 'vitest'
import { csvCell } from '@/lib/domain/csv'

describe('P3-10 reconciliation export cells', () => {
  it('quotes every cell and doubles quotes', () => {
    expect(csvCell('a "b" c')).toBe('"a ""b"" c"')
    expect(csvCell(null)).toBe('""')
  })

  it('neutralises spreadsheet formulas but keeps negative amounts', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`)
    expect(csvCell('+1+1')).toBe(`"'+1+1"`)
    expect(csvCell('@SUM(A1)')).toBe(`"'@SUM(A1)"`)
    expect(csvCell('-cmd')).toBe(`"'-cmd"`)
    expect(csvCell('-2500.25')).toBe('"-2500.25"')
    expect(csvCell('2500.25')).toBe('"2500.25"')
  })
})
