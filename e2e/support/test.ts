import { test as base, expect } from '@playwright/test'
import { settleOnNavigation } from './helpers'

/**
 * `test` for every spec: the default `page` waits for React's streamed content to settle after
 * each `goto` (see `waitForStreamedContent`), so strict-mode locators never see the hidden copy.
 */
export const test = base.extend({
  page: async ({ page }, provide) => {
    await provide(settleOnNavigation(page))
  },
})

export { expect }
