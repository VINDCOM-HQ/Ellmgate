import { expect, type Locator, type Page } from "@playwright/test"
import { dom, pickerRowWithKey } from "../support/dom-hooks"
import { runSlashCommand } from "./composer"
import { escapeAndExpectClosed, openSettingsTab } from "./dialogs"
import { en } from "../support/ui-strings"

export type ModelEntry = { readonly key: string; readonly name: string; readonly modelId: string }

export async function openModelPicker(page: Page): Promise<Locator> {
  return runSlashCommand(page, "/model", "model:pick")
}

export async function describeModelRow(row: Locator): Promise<ModelEntry> {
  await expect(row).toBeVisible()
  const key = await row.getAttribute("data-key")
  if (!key) throw new Error("The model picker row has no data-key")
  const name = (await row.locator("span").first().innerText()).trim()
  if (!name) throw new Error(`The model picker row ${key} has no visible name`)
  const modelId = key.slice(key.indexOf(":") + 1)
  return { key, name, modelId }
}

export async function firstListedModel(page: Page): Promise<ModelEntry> {
  const picker = await openModelPicker(page)
  const entry = await describeModelRow(picker.locator(dom.pickerRow).first())
  await escapeAndExpectClosed(page, picker)
  return entry
}

export function modelRow(picker: Locator, key: string): Locator {
  return picker.locator(pickerRowWithKey(key))
}

export async function openModelsSettings(page: Page, search: string) {
  const settings = await openSettingsTab(page, "Models")
  const searchField = settings.getByPlaceholder(en["models.picker.filter"])
  await expect(searchField).toBeVisible()
  await searchField.fill(search)

  const entry = settings.locator(dom.switchRoot).filter({ hasText: search }).first()
  const state = entry.locator(dom.switchInput)
  await expect(entry).toBeVisible()

  const flip = async (expectEnabled: boolean) => {
    await entry.locator(dom.switchControl).click()
    await expect(state).toHaveAttribute("aria-checked", String(expectEnabled))
  }

  return { settings, state, flip }
}
