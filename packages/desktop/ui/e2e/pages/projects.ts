import { expect, type Locator, type Page } from "@playwright/test"
import { forProject } from "../support/dom-hooks"
import { dropdownPanel } from "./menus"

export function projectHeader(page: Page): Locator {
  return page.locator(".group\/project")
}

export function projectSwitcher(page: Page, slug: string): Locator {
  return page.locator(forProject(slug).switcher).first()
}

export async function openProjectHeaderMenu(page: Page): Promise<Locator> {
  const header = projectHeader(page).first()
  await header.hover()
  const trigger = header.getByRole("button", { name: "More options" }).first()
  await expect(trigger).toBeVisible()
  await trigger.click({ force: true })
  const menu = dropdownPanel(page)
  await expect(menu).toBeVisible()
  return menu
}
