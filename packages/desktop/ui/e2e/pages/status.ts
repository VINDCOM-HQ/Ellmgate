import { expect, type Locator, type Page } from "@playwright/test"
import { dom } from "../support/dom-hooks"
import { releaseFocus } from "./dialogs"
import { titlebarRight } from "./session-header"

export const STATUS_TABS = { servers: /servers/i, mcp: /mcp/i, plugins: /plugins/i } as const

export async function openStatusPopover(page: Page): Promise<Locator> {
  await releaseFocus(page)

  const popover = page.locator(dom.popoverBody).filter({ has: page.locator(dom.tabset) })
  if (await popover.isVisible().catch(() => false)) return popover

  const trigger = titlebarRight(page)
    .getByRole("button", { name: /status/i })
    .first()
  await expect(trigger).toBeVisible()
  await trigger.click()
  await expect(popover).toBeVisible()
  return popover
}

export function statusTab(popover: Locator, tab: keyof typeof STATUS_TABS): Locator {
  return popover.getByRole("tab", { name: STATUS_TABS[tab] })
}

export function visibleTabPanel(popover: Locator): Locator {
  return popover.locator('[role="tabpanel"]:visible').first()
}
