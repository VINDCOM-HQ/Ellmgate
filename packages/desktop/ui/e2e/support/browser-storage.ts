import type { Page } from "@playwright/test"
import { parseJsonOrNull, valueAt } from "./json-path"
import { projectStoreInitScript } from "./project-store"

export const STORAGE_KEYS = {
  settings: "settings.v3",
  model: "ellmgate.global.dat:model",
  language: "ellmgate.global.dat:language",
  appearance: "ellmgate-appearance",
} as const

const SEEDED_MODEL = { providerId: "openai", modelId: "gpt-5-nano" }

export async function seedBeforeLoad(page: Page, key: string, value: unknown): Promise<void> {
  await page.addInitScript(
    (entry: { key: string; json: string }) => {
      localStorage.setItem(entry.key, entry.json)
    },
    { key, json: JSON.stringify(value) },
  )
}

export async function seedWorkspaceState(
  page: Page,
  input: { directories: readonly string[]; origins: readonly string[] },
): Promise<void> {
  await page.addInitScript({ content: projectStoreInitScript(input) })
  await seedBeforeLoad(page, STORAGE_KEYS.model, { recent: [SEEDED_MODEL], user: [], variant: {} })
}

export async function readStoredJson(page: Page, key: string): Promise<unknown> {
  const raw = await page.evaluate((name) => localStorage.getItem(name), key)
  return parseJsonOrNull(raw)
}

export async function storedSetting(page: Page, ...path: string[]): Promise<unknown> {
  return valueAt(await readStoredJson(page, STORAGE_KEYS.settings), path)
}
