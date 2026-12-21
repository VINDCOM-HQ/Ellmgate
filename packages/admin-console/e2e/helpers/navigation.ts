import { expect, type Page } from "@playwright/test"

export async function openHydrated(page: Page, path: string): Promise<void> {
  await page.goto(path, { waitUntil: "domcontentloaded" })
  await expect(page.locator("html")).toHaveAttribute("data-booted", "true")
}
