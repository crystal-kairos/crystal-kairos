import { describe, expect, it } from 'vitest'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { parseCsvRecords, parseCsvWithHeader, CsvFormatError } from '@/lib/import/csv'
import {
  computeApprovalHash,
  isIsoDate,
  parseMemberRows,
  parseOpeningBalanceRows,
  sumMoney,
} from '@/lib/domain/member-import'
import { resolveImportFile } from '@/scripts/import-members'

const TODAY = '2026-12-07'
const MEMBER_HEADER = 'source_row_id,full_name,email,phone_number,date_of_birth,gender,address,occupation,membership_number,joined_on'

describe('CSV reader (P5-04)', () => {
  it('handles quotes, escaped quotes, CRLF, a BOM, embedded newlines and blank lines', () => {
    const text = '﻿a,b,c\r\n"x, y","he said ""hi""",z\r\n\r\n"multi\nline",,last\n'
    expect(parseCsvRecords(text)).toEqual([
      { line: 1, fields: ['a', 'b', 'c'] },
      { line: 2, fields: ['x, y', 'he said "hi"', 'z'] },
      { line: 4, fields: ['multi\nline', '', 'last'] },
    ])
  })

  it('rejects broken quoting, unknown/missing columns and ragged rows', () => {
    expect(() => parseCsvRecords('a,"b')).toThrow(CsvFormatError)
    expect(() => parseCsvRecords('a,"b"c')).toThrow(/closing quote/)
    expect(() => parseCsvWithHeader('a,b\n1,2', { required: ['a'], optional: [] })).toThrow(/unknown column "b"/)
    expect(() => parseCsvWithHeader('a\n1', { required: ['a', 'b'] })).toThrow(/missing required column "b"/)
    expect(() => parseCsvWithHeader('a,b\n1', { required: ['a', 'b'] })).toThrow(/expected 2 fields/)
    expect(() => parseCsvWithHeader('', { required: ['a'] })).toThrow(/empty/)
  })
})

describe('member import rules (P5-04)', () => {
  it('normalises valid member rows', () => {
    const csv = `${MEMBER_HEADER}\nm1,  Ada   Obi ,ADA@Example.TEST,0803 111 0001,1990-01-31,female,,,ck-42,2020-05-01\n`
    const { rows, issues, recordCount } = parseMemberRows(csv, TODAY)
    expect(issues).toEqual([])
    expect(recordCount).toBe(1)
    expect(rows[0]).toMatchObject({
      sourceRowId: 'm1',
      name: 'Ada Obi',
      email: 'ada@example.test',
      phoneNumber: '+2348031110001',
      gender: 'FEMALE',
      membershipNumber: 'CK-000042',
      joinedOn: '2020-05-01',
    })
  })

  it('reports invalid fields and duplicates within the file, by line', () => {
    const csv = [
      MEMBER_HEADER,
      'm1,Ada,ada@example.test,08031110001,,,,,,',
      'm1,Bola,bola@example.test,08031110001,,,,,,', // duplicate id and phone
      'm3,C,not-an-email,8031110003,2030-01-01,X,,,ABC,2099-01-01',
    ].join('\n')
    const { rows, issues } = parseMemberRows(csv, TODAY)
    expect(rows.map((r) => r.sourceRowId)).toEqual(['m1', 'm1'])
    const codes = (line: number) => issues.filter((i) => i.line === line).map((i) => i.code).sort()
    expect(codes(3)).toEqual(['DUPLICATE_IN_FILE', 'DUPLICATE_IN_FILE'])
    expect(codes(4)).toEqual(
      ['INVALID_DATE_OF_BIRTH', 'INVALID_EMAIL', 'INVALID_GENDER', 'INVALID_JOINED_ON', 'INVALID_MEMBERSHIP_NUMBER', 'INVALID_NAME', 'INVALID_PHONE'].sort(),
    )
  })

  it('parses optional legacy_membership_number and rejects case-insensitive duplicates in file (UF-07)', () => {
    const csv = [
      'source_row_id,full_name,email,phone_number,legacy_membership_number',
      'm1,Ada Obi,ada@example.test,08031110001,  OLD-0042  ',
      'm2,Bola Ade,bola@example.test,08031110002,old-0042',
      `m3,Chidi Eze,chidi@example.test,08031110003,${'X'.repeat(65)}`,
    ].join('\n')
    const { rows, issues } = parseMemberRows(csv, TODAY)
    expect(rows[0].legacyMembershipNumber).toBe('OLD-0042')
    expect(issues.map((i) => [i.line, i.code])).toEqual([
      [4, 'INVALID_LEGACY_MEMBERSHIP_NUMBER'],
      [3, 'DUPLICATE_IN_FILE'],
    ])
  })

  it('validates opening balances: wallet only, plain 2-decimal amounts, past dates', () => {
    const csv = [
      'source_row_id,member_source_row_id,balance_type,amount,as_of,note',
      'b1,m1,wallet,1500,2026-11-30,ok',
      'b2,m1,SAVINGS,10.00,2026-11-30,',
      'b3,m1,WALLET,"1,500",2026-11-30,',
      'b4,m1,WALLET,0,2026-11-30,',
      'b5,m1,WALLET,10.555,2027-01-01,',
      'b1,m1,WALLET,5,2026-11-30,',
    ].join('\n')
    const { rows, issues } = parseOpeningBalanceRows(csv, TODAY)
    expect(rows).toEqual([
      { line: 2, sourceRowId: 'b1', memberSourceRowId: 'm1', balanceType: 'WALLET', amount: '1500.00', asOf: '2026-11-30', note: 'ok' },
    ])
    expect(issues.map((i) => [i.line, i.code])).toEqual([
      [3, 'UNSUPPORTED_BALANCE_TYPE'],
      [4, 'INVALID_AMOUNT'],
      [5, 'INVALID_AMOUNT'],
      [6, 'INVALID_AMOUNT'],
      [6, 'INVALID_AS_OF'],
      [7, 'DUPLICATE_IN_FILE'],
    ])
  })

  it('sums money exactly and checks calendar dates', () => {
    expect(sumMoney(['0.10', '0.20', '1000000.05'])).toBe('1000000.35')
    expect(sumMoney([])).toBe('0.00')
    expect(isIsoDate('2026-02-29')).toBe(false)
    expect(isIsoDate('2028-02-29')).toBe(true)
  })

  it('ties the approval hash to the source label and both files', () => {
    const h = computeApprovalHash('src', 'a', 'b')
    expect(h).toMatch(/^[0-9a-f]{64}$/)
    expect(computeApprovalHash('src', 'a', 'b')).toBe(h)
    expect(computeApprovalHash('src2', 'a', 'b')).not.toBe(h)
    expect(computeApprovalHash('src', 'a ', 'b')).not.toBe(h)
    expect(computeApprovalHash('src', 'a', null)).not.toBe(h)
  })

  it('refuses import files inside the project folder (except .import/)', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ck-import-'))
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ck-src-'))
    fs.mkdirSync(path.join(root, 'public'))
    fs.mkdirSync(path.join(root, '.import'))
    for (const p of [path.join(root, 'public/m.csv'), path.join(root, '.import/m.csv'), path.join(outside, 'm.csv')]) fs.writeFileSync(p, 'x')
    expect(() => resolveImportFile(path.join(root, 'public/m.csv'), root, undefined)).toThrow(/Refusing/)
    expect(resolveImportFile(path.join(root, '.import/m.csv'), root, undefined)).toBe(path.join(root, '.import/m.csv'))
    expect(resolveImportFile('m.csv', root, outside)).toBe(path.join(outside, 'm.csv'))
    expect(() => resolveImportFile(path.join(outside, 'missing.csv'), root, undefined)).toThrow(/not found/)
  })
})
