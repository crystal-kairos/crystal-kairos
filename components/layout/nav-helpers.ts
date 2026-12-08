export const ADMIN_MOBILE_PRIMARY_IDS = [
  'dashboard',
  'payments',
  'members',
  'payouts',
] as const

export const MEMBER_MOBILE_PRIMARY_IDS = [
  'dashboard',
  'savings',
  'loans',
  'eajo',
] as const

export interface NavItemLike {
  id: string
  href: string
}

/**
 * Returns true when `pathname` matches a nav item's route (exact match for the
 * dashboard root `itemHref === ''`, prefix match for sub-sections).
 */
export function isNavItemActive(
  pathname: string,
  basePath: string,
  itemHref: string,
): boolean {
  if (!basePath) return false
  const normalizedPath = pathname.endsWith('/') && pathname.length > 1
    ? pathname.slice(0, -1)
    : pathname
  const fullHref = itemHref ? `${basePath}${itemHref}` : basePath

  if (itemHref === '') {
    return normalizedPath === basePath
  }

  return normalizedPath === fullHref || normalizedPath.startsWith(`${fullHref}/`)
}

/**
 * Splits permitted admin nav items into the 4 primary bottom-bar slots
 * (Dashboard, Payments, Members, Payouts — in that order) and the rest for
 * the mobile "More" sheet.
 */
export function splitAdminMobileNav<T extends NavItemLike>(
  permittedItems: readonly T[],
): { primaryItems: T[]; moreItems: T[] } {
  const byId = new Map(permittedItems.map((item) => [item.id, item]))
  const primarySet = new Set<string>(ADMIN_MOBILE_PRIMARY_IDS)

  const primaryItems: T[] = []
  for (const id of ADMIN_MOBILE_PRIMARY_IDS) {
    const found = byId.get(id)
    if (found) {
      primaryItems.push(found)
    }
  }

  const moreItems = permittedItems.filter((item) => !primarySet.has(item.id))
  return { primaryItems, moreItems }
}
