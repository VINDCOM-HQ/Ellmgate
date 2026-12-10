import { expect, type Locator, type Page } from "@playwright/test"
import { forProject } from "../support/dom-hooks"
import { en } from "../support/ui-strings"
import { openSidebar } from "./sidebar"

export async function showProjectList(page: Page): Promise<void> {
  await openSidebar(page)
  await page.getByRole("button", { name: en["nav.tab.projects"], exact: true }).first().click()
}

export function projectRow(page: Page, slug: string): Locator {
  return page.locator(forProject(slug).row).first()
}

export async function openProjectMenu(page: Page, slug: string): Promise<Locator> {
  const row = projectRow(page, slug)
  await expect(row).toBeVisible()
  await row.getByRole("button").first().click({ button: "right" })
  const menu = page.getByRole("menu")
  await expect(menu).toBeVisible()
  return menu
}
