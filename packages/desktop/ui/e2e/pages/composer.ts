import { expect, type Locator, type Page } from "@playwright/test"
import { dialogs } from "./dialogs"
import { dom, slashCommand } from "../support/dom-hooks"

export function composer(page: Page): Locator {
  return page.locator(dom.composer)
}

export async function typeIntoComposer(page: Page, text: string): Promise<void> {
  await composer(page).click()
  await page.keyboard.type(text)
}

export function workingFolder(page: Page): Locator {
  return page.locator(dom.promptDirectory)
}

export function sendButton(page: Page): Locator {
  return page.locator(dom.promptSend)
}

export async function waitForWorkingFolder(page: Page): Promise<void> {
  await expect(workingFolder(page)).toHaveAttribute("data-state", "resolved")
}

export async function submitComposer(page: Page, text: string): Promise<void> {
  await waitForWorkingFolder(page)
  await typeIntoComposer(page, text)
  await page.keyboard.press("Enter")
}

export async function acceptSuggestion(page: Page, option: Locator, key: "Enter" | "Tab"): Promise<void> {
  await expect(option).toBeVisible()
  await option.hover()
  await page.keyboard.press(key)
}

export async function runSlashCommand(page: Page, typed: string, commandId: string): Promise<Locator> {
  await typeIntoComposer(page, typed)
  await acceptSuggestion(page, page.locator(slashCommand(commandId)), "Enter")
  const dialog = dialogs(page)
  await expect(dialog).toBeVisible()
  return dialog
}

export function composerForm(page: Page): Locator {
  return composer(page).locator("xpath=ancestor::form[1]")
}
