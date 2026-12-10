import type { Page } from "@playwright/test"
import { test, expect, type InScratchProject } from "../../support/harness"
import { openSidebar } from "../../pages/sidebar"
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
        await page
          .getByRole("button", { name: /^projects$/i })
          .first()
          .click()
        await run({ directory, slug: workspaceSlug(directory) })
      },
      { extra: [directory] },
    )
  } finally {
    await cleanupTestProject(directory)
  }
}

const projectRow = (page: Page, slug: string) => page.locator(`[data-project="${slug}"]`).first()

test.describe("removing projects from the list", () => {
  test("the hover action removes a project from the list and keeps its folder", async ({ page, inScratchProject }) => {
    await withSecondProject(page, inScratchProject, async (second) => {
      const row = projectRow(page, second.slug)
      await expect(row).toBeVisible()
      await row.hover()
      const remove = row.locator('[data-action="remove-project"]')
      await expect(remove).toBeVisible()
      await remove.click()
      await expect(page.locator(`[data-project="${second.slug}"]`)).toHaveCount(0)
    })
  })

  test("Remove from list in the right-click menu removes the project", async ({ page, inScratchProject }) => {
    await withSecondProject(page, inScratchProject, async (second) => {
      const row = projectRow(page, second.slug)
      await expect(row).toBeVisible()
      await row.locator("button").first().click({ button: "right" })
      await page.getByRole("menuitem", { name: /remove from list/i }).click()
      await expect(page.locator(`[data-project="${second.slug}"]`)).toHaveCount(0)
    })
  })
})
