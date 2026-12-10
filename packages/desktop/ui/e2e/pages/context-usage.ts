import { expect, type Locator, type Page } from "@playwright/test"
import { dom } from "../support/dom-hooks"
import { en } from "../support/ui-strings"

export function contextUsageMeter(page: Page): Locator {
  return page.getByRole("button", { name: en["usage.meter.open"] })
}

export async function openContextUsage(page: Page): Promise<Locator> {
  const meter = contextUsageMeter(page)
  await expect(meter).toBeVisible()
  await expect(meter.locator(dom.ringMeter)).toBeVisible()
  await meter.click()
  const panel = page.locator(dom.popoverPanel).filter({ has: page.locator(dom.contextUsage) })
  await expect(panel).toBeVisible()
  return panel
}
