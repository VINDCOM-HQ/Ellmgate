import { expect, type Locator, type Page } from "@playwright/test"
import { dom, keybindButton } from "../support/dom-hooks"
import { storedSetting } from "../support/browser-storage"
import { openSettingsDialog, openSettingsTab } from "./dialogs"

export type SettingsSection = "General" | "Appearance" | "Notifications"

export async function revealSettingsControl(
  page: Page,
  selector: string,
  section: SettingsSection = "General",
): Promise<{ dialog: Locator; control: Locator }> {
  const dialog = section === "General" ? await openSettingsDialog(page) : await openSettingsTab(page, section)
  const control = dialog.locator(selector)
  await expect(control).toBeVisible()
  return { dialog, control }
}

export async function chooseOption(page: Page, select: Locator, option: string | number): Promise<void> {
  await select.locator(dom.chooserAnchor).click()
  const items = page.locator(dom.chooserItem)
  const item = typeof option === "number" ? items.nth(option) : items.filter({ hasText: option })
  await item.click()
}

export function switchParts(container: Locator) {
  const input = container.locator(dom.switchInput)
  return {
    isChecked: () => input.evaluate((element: HTMLInputElement) => element.checked),
    isDisabled: () => input.evaluate((element: HTMLInputElement) => element.disabled),
    flip: () => container.locator(dom.switchControl).click(),
  }
}

export async function expectStoredSetting(page: Page, path: readonly string[], expected: unknown): Promise<void> {
  await expect.poll(() => storedSetting(page, ...path)).toEqual(expected)
}

export async function openShortcuts(page: Page): Promise<Locator> {
  return openSettingsTab(page, "Shortcuts")
}

export function shortcutButton(dialog: Locator, id: string): Locator {
  return dialog.locator(keybindButton(id))
}

export async function recordShortcut(page: Page, button: Locator, keys: string): Promise<void> {
  await expect(button).toBeVisible()
  await button.click()
  await expect(button).toHaveText(/press/i)
  await page.keyboard.press(keys)
}

export async function rebindShortcut(
  page: Page,
  input: { id: string; keys: string; shows: string; stored: string; initially?: string },
): Promise<Locator> {
  const dialog = await openShortcuts(page)
  const button = shortcutButton(dialog, input.id)
  if (input.initially) await expect(button).toContainText(input.initially)
  await recordShortcut(page, button, input.keys)
  await expect(button).toContainText(input.shows)
  await expectStoredSetting(page, ["keybinds", input.id], input.stored)
  return dialog
}

export function themeRadio(dialog: Locator, name: string): Locator {
  return dialog.getByRole("radio", { name, exact: true })
}
