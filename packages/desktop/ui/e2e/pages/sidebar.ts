import { expect, type Page } from "@playwright/test"
import { settled } from "../support/settled"
import { shortcutModifier } from "../support/engine"
import { releaseFocus } from "./dialogs"

const COLLAPSED_MARKER = /xl:border-l/

function mainArea(page: Page) {
  return page.locator("main")
}

export async function isSidebarCollapsed(page: Page): Promise<boolean> {
  const classes = (await mainArea(page).getAttribute("class")) ?? ""
  return COLLAPSED_MARKER.test(classes)
}

export async function pressSidebarShortcut(page: Page): Promise<void> {
  await releaseFocus(page)
  await page.keyboard.press(`${shortcutModifier}+B`)
}

export async function expectSidebarCollapsed(page: Page, collapsed: boolean, timeout?: number): Promise<void> {
  const main = mainArea(page)
  if (collapsed) await expect(main).toHaveClass(COLLAPSED_MARKER, { timeout })
  else await expect(main).not.toHaveClass(COLLAPSED_MARKER, { timeout })
}

async function requestSidebarFlip(page: Page): Promise<void> {
  const button = page.getByRole("button", { name: /toggle sidebar/i }).first()
  if (await button.isVisible().catch(() => false)) await button.click()
  else await pressSidebarShortcut(page)
}

async function setSidebarCollapsed(page: Page, collapsed: boolean): Promise<void> {
  if ((await isSidebarCollapsed(page)) === collapsed) return
  await requestSidebarFlip(page)
  if (await settled(expectSidebarCollapsed(page, collapsed, 1_500))) return
  await pressSidebarShortcut(page)
  await expectSidebarCollapsed(page, collapsed)
}

export async function openSidebar(page: Page): Promise<void> {
  await setSidebarCollapsed(page, false)
}

export async function collapseSidebar(page: Page): Promise<void> {
  await setSidebarCollapsed(page, true)
}
