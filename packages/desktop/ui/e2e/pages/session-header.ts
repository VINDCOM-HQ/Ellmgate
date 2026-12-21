import { expect, type Locator, type Page } from "@playwright/test"
import { dom } from "../support/dom-hooks"
import { SCRATCH_PROJECT_PREFIX } from "../support/scratch-projects"
import { en } from "../support/ui-strings"

export function sessionScroller(page: Page): Locator {
  return page.locator(".scroll-thin").first()
}

export function sessionHeading(page: Page): Locator {
  return page.getByRole("heading", { level: 1 }).first()
}

function sessionActionsMenu(page: Page): Locator {
  const hasItem = (name: RegExp) => ({ has: page.getByRole("menuitem", { name }) })
  return page
    .locator(dom.dropdownPanel)
    .filter(hasItem(/rename/i))
    .filter(hasItem(/archive/i))
    .filter(hasItem(/delete/i))
    .first()
}

export async function openSessionActions(page: Page, sessionId: string): Promise<Locator> {
  await expect(page).toHaveURL(new RegExp(`/session/${sessionId}(?:[/?#]|$)`))

  const scroller = sessionScroller(page)
  await expect(scroller).toBeVisible()
  await expect(scroller.getByRole("heading", { level: 1 }).first()).toBeVisible({ timeout: 30_000 })

  const menu = sessionActionsMenu(page)
  if (await menu.isVisible().catch(() => false)) return menu

  const trigger = scroller.getByRole("button", { name: /more actions/i }).first()
  await expect(trigger).toBeVisible()
  const scratchApproval = page
    .getByRole("status", { name: en["attention.approval.title"], exact: true })
    .filter({ hasText: `${SCRATCH_PROJECT_PREFIX}-` })
  await page.addLocatorHandler(scratchApproval, async (notice) => {
    await notice.getByText(en["shared.btn.dismiss"], { exact: true }).click()
  })
  try {
    await trigger.click()
  } finally {
    await page.removeLocatorHandler(scratchApproval)
  }
  await expect(menu).toBeVisible()
  return menu
}

export function titlebarRight(page: Page): Locator {
  return page.locator(dom.titlebarRight)
}
