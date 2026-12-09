import { describe, it, expect } from 'vitest'
import {
  DEFAULT_BANK_NAME_POLICY,
  IGNORED_NAME_TITLES,
  MIN_NAME_OVERRIDE_REASON_LENGTH,
  evaluateBankAccountNamePolicy,
  isBankNamePolicyTighter,
  isValidBankNamePolicy,
  matchesNamePolicy,
  normaliseBankNamePolicy,
  normalizeNameTokens,
  validateNameOverrideReason,
} from '@/lib/domain/bank-name-policy'

describe('UF-09 bank name-match policy (unit tests)', () => {
  describe('normalizeNameTokens', () => {
    it('normalises case, strips punctuation, extra spaces, and diacritics', () => {
      expect(normalizeNameTokens('  RABIU,  Tunde-James!  ')).toEqual([
        'rabiu',
        'tunde',
        'james',
      ])
      expect(normalizeNameTokens('Ọlúmìdé   Bákàrè')).toEqual(['olumide', 'bakare'])
    })

    it('ignores all configured titles from IGNORED_NAME_TITLES', () => {
      const sampleTitles = [
        'Mr',
        'Mrs.',
        'Miss',
        'Ms.',
        'Dr.',
        'Prof.',
        'Engr.',
        'Chief',
        'Alhaji',
        'Alhaja',
        'Hajia',
        'Pastor',
        'Rev.',
        'Barr.',
        'Oba',
        'Otunba',
      ]
      for (const title of sampleTitles) {
        expect(IGNORED_NAME_TITLES.has(title.replace(/\./g, '').toLowerCase())).toBe(true)
        expect(normalizeNameTokens(`${title} Tunde Rabiu`)).toEqual(['tunde', 'rabiu'])
      }
    })

    it('drops single-letter initials such as "T" and "T."', () => {
      expect(normalizeNameTokens('T. Rabiu')).toEqual(['rabiu'])
      expect(normalizeNameTokens('T J Rabiu')).toEqual(['rabiu'])
      expect(normalizeNameTokens('T. J. Rabiu')).toEqual(['rabiu'])
      expect(normalizeNameTokens('Dr. T. Rabiu')).toEqual(['rabiu'])
    })
  })

  describe('matchesNamePolicy — STRICT', () => {
    it('accepts the exact same set of name tokens in any order', () => {
      const res = matchesNamePolicy('Tunde James Rabiu', 'Rabiu Tunde James', 'STRICT')
      expect(res.isMatch).toBe(true)
      expect(res.policy).toBe('STRICT')
      expect(res.similarityScore).toBe(1)
    })

    it('ignores titles and punctuation under STRICT', () => {
      expect(
        matchesNamePolicy('Chief Dr. Tunde James Rabiu', 'RABIU, TUNDE JAMES', 'STRICT').isMatch,
      ).toBe(true)
      expect(
        matchesNamePolicy('Alhaja Hajia Fatima Musa', 'Musa Fatima', 'STRICT').isMatch,
      ).toBe(true)
      expect(
        matchesNamePolicy('Otunba Engr. Femi Adewale', 'ADEWALE FEMI', 'STRICT').isMatch,
      ).toBe(true)
    })

    it('rejects partial matches (extra or missing middle name) under STRICT', () => {
      const missingMiddle = matchesNamePolicy('Tunde James Rabiu', 'Rabiu Tunde', 'STRICT')
      expect(missingMiddle.isMatch).toBe(false)
      expect(missingMiddle.reason).toContain('strict')

      const extraMiddle = matchesNamePolicy('Rabiu Tunde', 'Tunde James Rabiu', 'STRICT')
      expect(extraMiddle.isMatch).toBe(false)
    })

    it('rejects initials and single-name members under STRICT', () => {
      expect(matchesNamePolicy('T. Rabiu', 'Tunde Rabiu', 'STRICT').isMatch).toBe(false)
      expect(matchesNamePolicy('Tunde', 'Tunde', 'STRICT').isMatch).toBe(false)
      expect(matchesNamePolicy('Tunde T. Rabiu', 'Tunde James Rabiu', 'STRICT').isMatch).toBe(
        false,
      )
    })
  })

  describe('matchesNamePolicy — PARTIAL (default)', () => {
    it('defaults to PARTIAL when policy is omitted', () => {
      expect(DEFAULT_BANK_NAME_POLICY).toBe('PARTIAL')
      const res = matchesNamePolicy('Tunde James Rabiu', 'Rabiu Tunde')
      expect(res.policy).toBe('PARTIAL')
      expect(res.isMatch).toBe(true)
    })

    it('accepts at least two tokens in common in either direction (2 vs 3 and 3 vs 2)', () => {
      // 3-name member vs 2-name account
      expect(matchesNamePolicy('Tunde James Rabiu', 'Rabiu Tunde', 'PARTIAL').isMatch).toBe(true)
      // 2-name member vs 3-name account
      expect(matchesNamePolicy('Rabiu Tunde', 'Tunde James Rabiu', 'PARTIAL').isMatch).toBe(true)
      // 3-name member vs 3-name account (reordered)
      expect(
        matchesNamePolicy('Tunde James Rabiu', 'Rabiu Tunde James', 'PARTIAL').isMatch,
      ).toBe(true)
      // 3-name member vs 3-name account sharing 2 tokens
      expect(
        matchesNamePolicy('Tunde James Rabiu', 'Rabiu Tunde Olawale', 'PARTIAL').isMatch,
      ).toBe(true)
    })

    it('ignores titles while requiring two real matching names', () => {
      expect(matchesNamePolicy('Oba Adeyemi Ojo', 'OJO ADEYEMI', 'PARTIAL').isMatch).toBe(true)
      expect(
        matchesNamePolicy('Rev. Pastor John Okafor', 'Okafor John Emeka', 'PARTIAL').isMatch,
      ).toBe(true)
      expect(
        matchesNamePolicy('Barr. Chidi Eze', 'Eze Chidi', 'PARTIAL').isMatch,
      ).toBe(true)
      // Two titles matching with only 1 real name must NOT match
      expect(
        matchesNamePolicy('Chief Dr. Tunde', 'Chief Dr. Tunde Okafor', 'PARTIAL').isMatch,
      ).toBe(false)
    })

    it('rejects only one token in common', () => {
      const res = matchesNamePolicy('Tunde Rabiu', 'Tunde Okafor', 'PARTIAL')
      expect(res.isMatch).toBe(false)
      expect(res.matchedTokens).toEqual(['tunde'])
    })

    it('rejects a member who has only one name', () => {
      expect(matchesNamePolicy('Tunde', 'Tunde', 'PARTIAL').isMatch).toBe(false)
      expect(matchesNamePolicy('Tunde', 'Tunde Rabiu', 'PARTIAL').isMatch).toBe(false)
      expect(matchesNamePolicy('Dr. Tunde', 'Tunde Rabiu', 'PARTIAL').isMatch).toBe(false)
    })

    it('does not count initials ("T" or "T.") as matching names', () => {
      expect(matchesNamePolicy('T. Rabiu', 'Tunde Rabiu', 'PARTIAL').isMatch).toBe(false)
      expect(matchesNamePolicy('T Rabiu', 'T Rabiu', 'PARTIAL').isMatch).toBe(false)
      expect(matchesNamePolicy('T. J. Rabiu', 'Tunde James Rabiu', 'PARTIAL').isMatch).toBe(
        false,
      )
      // Initial ignored, but 2 real names still match -> accepted
      expect(matchesNamePolicy('Tunde J. Rabiu', 'Rabiu Tunde', 'PARTIAL').isMatch).toBe(true)
    })

    it('rejects empty or completely unrelated names', () => {
      expect(matchesNamePolicy('', 'Tunde Rabiu', 'PARTIAL').isMatch).toBe(false)
      expect(matchesNamePolicy('Tunde Rabiu', '', 'PARTIAL').isMatch).toBe(false)
      expect(matchesNamePolicy('Ade Wale', 'Emeka Chukwu Okafor', 'PARTIAL').isMatch).toBe(false)
    })
  })

  describe('matchesNamePolicy — RELAXED', () => {
    it('accepts any account name while still reporting similarity metadata', () => {
      const res = matchesNamePolicy('Ade Wale', 'Emeka Chukwu Okafor', 'RELAXED')
      expect(res.isMatch).toBe(true)
      expect(res.policy).toBe('RELAXED')
      expect(res.similarityScore).toBe(0)
      expect(res.matchedTokens).toEqual([])

      expect(matchesNamePolicy('Tunde', 'Completely Different Enterprise', 'RELAXED').isMatch).toBe(
        true,
      )
    })
  })

  describe('policy helpers, overrides and validation', () => {
    it('detects policy tightening strictly (RELAXED -> PARTIAL -> STRICT)', () => {
      expect(isBankNamePolicyTighter('RELAXED', 'PARTIAL')).toBe(true)
      expect(isBankNamePolicyTighter('RELAXED', 'STRICT')).toBe(true)
      expect(isBankNamePolicyTighter('PARTIAL', 'STRICT')).toBe(true)

      expect(isBankNamePolicyTighter('STRICT', 'STRICT')).toBe(false)
      expect(isBankNamePolicyTighter('PARTIAL', 'PARTIAL')).toBe(false)
      expect(isBankNamePolicyTighter('STRICT', 'PARTIAL')).toBe(false)
      expect(isBankNamePolicyTighter('STRICT', 'RELAXED')).toBe(false)
      expect(isBankNamePolicyTighter('PARTIAL', 'RELAXED')).toBe(false)
    })

    it('normalises unknown values to PARTIAL', () => {
      expect(isValidBankNamePolicy('STRICT')).toBe(true)
      expect(isValidBankNamePolicy('PARTIAL')).toBe(true)
      expect(isValidBankNamePolicy('RELAXED')).toBe(true)
      expect(isValidBankNamePolicy('LOOSE')).toBe(false)
      expect(normaliseBankNamePolicy('INVALID')).toBe('PARTIAL')
      expect(normaliseBankNamePolicy(null)).toBe('PARTIAL')
    })

    it('treats accounts with nameCheckOverrideAt as compliant regardless of policy', () => {
      const overridden = evaluateBankAccountNamePolicy(
        'Tunde James Rabiu',
        { accountName: 'COMPLETELY DIFFERENT NAME', nameCheckOverrideAt: new Date() },
        'STRICT',
      )
      expect(overridden.isMatch).toBe(false)
      expect(overridden.overridden).toBe(true)
      expect(overridden.compliant).toBe(true)

      const normal = evaluateBankAccountNamePolicy(
        'Tunde James Rabiu',
        { accountName: 'Rabiu Tunde', nameCheckOverrideAt: null },
        'STRICT',
      )
      expect(normal.isMatch).toBe(false)
      expect(normal.overridden).toBe(false)
      expect(normal.compliant).toBe(false)
    })

    it('requires a written override reason of at least 10 trimmed characters', () => {
      expect(MIN_NAME_OVERRIDE_REASON_LENGTH).toBe(10)
      expect(validateNameOverrideReason('').ok).toBe(false)
      expect(validateNameOverrideReason('   short   ').ok).toBe(false)
      expect(validateNameOverrideReason('123456789').ok).toBe(false)
      expect(validateNameOverrideReason('  Verified maiden name on ID  ')).toEqual({
        ok: true,
        reason: 'Verified maiden name on ID',
      })
      expect(validateNameOverrideReason('x'.repeat(501)).ok).toBe(false)
    })
  })
})
