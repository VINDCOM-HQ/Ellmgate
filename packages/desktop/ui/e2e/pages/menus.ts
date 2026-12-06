import { expect, type Locator, type Page } from "@playwright/test"
import { dom } from "../support/dom-hooks"

export function dropdownPanel(page: Page): Locator {
  return page.locator(dom.dropdownPanel).first()
}

export async function chooseMenuItem(
  menu: Locator,
  label: string | RegExp,
  options: { force?: boolean } = {},
): Promise<void> {
  const entry = menu.getByRole("menuitem").filter({ hasText: label }).first()
  await expect(entry).toBeVisible()
  await entry.click({ force: options.force })
}
