/**
 * How much a member-initiated wallet payment takes from the wallet (owner decision 2026-12-07).
 * Client-safe (no server imports).
 *
 * - The amount needed is at least the available wallet: the whole available wallet is applied.
 * - The amount needed is less: only the amount needed is applied; the rest stays in the wallet.
 */
export interface WalletApplicationPlan {
  /** What will be taken from the wallet. */
  deducted: number
  /** True when the whole available wallet is applied. */
  usesWholeWallet: boolean
  /** What is still owed after the payment (needed − deducted). */
  stillOwed: number
  /** What stays in the wallet afterwards. */
  remaining: number
}

const kobo = (n: number) => Math.round((Number.isFinite(n) ? n : 0) * 100)

export function describeWalletApplication(needed: number, available: number): WalletApplicationPlan {
  const need = Math.max(0, kobo(needed))
  const have = Math.max(0, kobo(available))
  const usesWholeWallet = need >= have
  const deducted = usesWholeWallet ? have : need
  return {
    deducted: deducted / 100,
    usesWholeWallet,
    stillOwed: (need - deducted) / 100,
    remaining: (have - deducted) / 100,
  }
}
