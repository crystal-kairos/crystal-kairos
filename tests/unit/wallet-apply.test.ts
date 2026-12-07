import { describe, expect, it } from 'vitest'
import { describeWalletApplication } from '@/lib/domain/wallet-apply'

describe('describeWalletApplication (owner decision 2026-12-07)', () => {
  it('applies the whole wallet when the amount needed is equal or larger', () => {
    expect(describeWalletApplication(5000, 5000)).toEqual({ deducted: 5000, usesWholeWallet: true, stillOwed: 0, remaining: 0 })
    expect(describeWalletApplication(12000, 3000.5)).toEqual({ deducted: 3000.5, usesWholeWallet: true, stillOwed: 8999.5, remaining: 0 })
  })

  it('applies only the amount needed when the wallet holds more', () => {
    expect(describeWalletApplication(2500.25, 10000)).toEqual({ deducted: 2500.25, usesWholeWallet: false, stillOwed: 0, remaining: 7499.75 })
  })

  it('never goes below zero', () => {
    expect(describeWalletApplication(-5, 100).deducted).toBe(0)
    expect(describeWalletApplication(100, 0)).toEqual({ deducted: 0, usesWholeWallet: true, stillOwed: 100, remaining: 0 })
    expect(describeWalletApplication(Number.NaN, 100).deducted).toBe(0)
  })
})
