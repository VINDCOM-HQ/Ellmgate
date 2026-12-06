import { basename } from "node:path"
import type { Page } from "@playwright/test"
import { test, expect, type InScratchProject } from "../../support/harness"
import { chooseMenuItem, dropdownPanel } from "../../pages/menus"
import { projectHeader, projectSwitcher } from "../../pages/projects"
import { openSidebar } from "../../pages/sidebar"
import { forProject } from "../../support/dom-hooks"
import { sessionUrlPattern } from "../../support/routes"
import { cleanupTestProject, createTestProject } from "../../support/scratch-projects"
import { workspaceSlug } from "../../support/engine"

async function withSecondProject(
  page: Page,
  inScratchProject: InScratchProject,
  run: (second: { directory: string; slug: string }) => Promise<void>,
) {
  await page.setViewportSize({ width: 1400, height: 800 })
  const directory = await createTestProject()
  try {
    await inScratchProject(
      async () => {
        await openSidebar(page)
        await run({ directory, slug: workspaceSlug(directory) })
      },
      { extra: [directory] },
    )
  } finally {
    await cleanupTestProject(directory)
  }
}

test.describe("closing projects", () => {
  test("the hover card close button removes a project from the rail", async ({ page, inScratchProject }) => {
    await withSecondProject(page, inScratchProject, async (second) => {
      const switcher = projectSwitcher(page, second.slug)
      await expect(switcher).toBeVisible()
      await switcher.hover()

      const close = page.locator(forProject(second.slug).hoverClose).first()
      await expect(close).toBeVisible()
      await close.click()
      await expect(switcher).toHaveCount(0)
    })
  })

  test("Close in the project header menu removes the project from the rail", async ({ page, inScratchProject }) => {
    await withSecondProject(page, inScratchProject, async (second) => {
      const switcher = projectSwitcher(page, second.slug)
      await expect(switcher).toBeVisible()
      await switcher.click()
      await expect(page).toHaveURL(sessionUrlPattern(second.slug))

      const menuTrigger = forProject(second.slug).headerMenuTrigger
      const header = projectHeader(page)
        .filter({ has: page.locator(menuTrigger) })
        .first()
      await expect(header).toContainText(basename(second.directory))

      const trigger = header.locator(menuTrigger).first()
      await expect(trigger).toHaveCount(1)
      await trigger.focus()
      await page.keyboard.press("Enter")

      const menu = dropdownPanel(page)
      await expect(menu).toBeVisible({ timeout: 10_000 })
      await chooseMenuItem(menu, /^Close$/i, { force: true })
      await expect(switcher).toHaveCount(0)
    })
  })
})
