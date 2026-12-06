import { expect, type Locator, type Page } from "@playwright/test"

const FILE_TREE_TABS = '[data-component="tabset"][data-variant="pill"][data-scope="filetree"]'

export async function showFileTree(page: Page): Promise<Locator> {
  const toggle = page.getByRole("button", { name: "Toggle file tree" })
  const expanded = await toggle.getAttribute("aria-expanded")
  if (expanded !== "true") await toggle.click()
  const panel = page.locator(FILE_TREE_TABS)
  await expect(panel).toBeVisible()
  return panel
}

export async function showAllFiles(panel: Locator): Promise<void> {
  await panel.locator('[data-slot="tabset-tab"]').nth(1).click()
}

export async function walkTree(panel: Locator, segments: readonly string[]): Promise<void> {
  for (const segment of segments) {
    const entry = panel.getByRole("button", { name: segment, exact: true })
    await expect(entry).toBeVisible()
    await entry.click()
  }
}

export async function focusFileTab(page: Page, fileName: string): Promise<void> {
  const fileTab = page.getByRole("tab", { name: fileName })
  await expect(fileTab).toBeVisible()
  await fileTab.click()
}

export function codeView(page: Page): Locator {
  return page.locator('[data-component="code-view"]').first()
}
