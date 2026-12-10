import { expect, type Locator } from "@playwright/test"

export async function chooseMenuItem(
  menu: Locator,
  label: string | RegExp,
  options: { force?: boolean } = {},
): Promise<void> {
  const entry = menu.getByRole("menuitem").filter({ hasText: label }).first()
  await expect(entry).toBeVisible()
  await entry.click({ force: options.force })
}
