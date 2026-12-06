import { expect, type Locator, type Page } from "@playwright/test"
import { dom } from "../support/dom-hooks"
import { settled } from "../support/settled"
import { shortcutModifier } from "../support/engine"

const QUICK_WAIT = 1_500

export function dialogs(page: Page): Locator {
  return page.getByRole("dialog")
}

export async function releaseFocus(page: Page): Promise<void> {
  await page
    .evaluate(() => {
      const focused = document.activeElement
      if (focused instanceof HTMLElement) focused.blur()
    })
    .catch(() => undefined)
}

export async function openCommandPalette(page: Page): Promise<Locator> {
  await releaseFocus(page)
  await page.keyboard.press(`${shortcutModifier}+P`)
  const palette = dialogs(page)
  await expect(palette).toBeVisible()
  await expect(searchBox(palette)).toBeVisible()
  return palette
}

export function searchBox(dialog: Locator): Locator {
  return dialog.getByRole("textbox").first()
}

export async function openSettingsDialog(page: Page): Promise<Locator> {
  await releaseFocus(page)
  const dialog = dialogs(page)
  await page.keyboard.press(`${shortcutModifier}+Comma`).catch(() => undefined)
  if (await settled(dialog.waitFor({ state: "visible", timeout: 3_000 }))) return dialog

  await page.getByRole("button", { name: "Settings" }).first().click()
  await expect(dialog).toBeVisible()
  return dialog
}

export async function openSettingsTab(page: Page, tab: string): Promise<Locator> {
  const dialog = await openSettingsDialog(page)
  await dialog.getByRole("tab", { name: tab }).click()
  return dialog
}

export async function dismissDialog(page: Page, dialog: Locator): Promise<void> {
  for (const _attempt of [1, 2]) {
    await page.keyboard.press("Escape")
    if (await settled(dialog.waitFor({ state: "detached", timeout: QUICK_WAIT }))) return
  }
  await page.locator(dom.modalScrim).click({ position: { x: 5, y: 5 } })
  await expect(dialog).toHaveCount(0)
}

export async function escapeAndExpectClosed(page: Page, target: Locator): Promise<void> {
  await page.keyboard.press("Escape")
  await expect(target).toHaveCount(0)
}

export async function confirmInDialog(page: Page, label: string | RegExp): Promise<void> {
  const dialog = dialogs(page).first()
  await expect(dialog).toBeVisible()
  const confirm = dialog.getByRole("button").filter({ hasText: label }).first()
  await expect(confirm).toBeVisible()
  await confirm.click()
}
