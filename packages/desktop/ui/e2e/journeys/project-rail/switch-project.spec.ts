import { test, expect } from "../../support/harness"
import { projectRow, showProjectList } from "../../pages/projects"
import { sessionUrlPattern } from "../../support/routes"
import { cleanupTestProject, createTestProject } from "../../support/scratch-projects"
import { workspaceSlug } from "../../support/engine"

test("the project list switches between two open projects", async ({ page, inScratchProject }) => {
  await page.setViewportSize({ width: 1400, height: 800 })
  const secondDirectory = await createTestProject()

  try {
    await inScratchProject(
      async ({ routeSlug }) => {
        await showProjectList(page)

        for (const target of [workspaceSlug(secondDirectory), routeSlug]) {
          const row = projectRow(page, target)
          await expect(row).toBeVisible()
          await row.getByRole("button").first().click()
          await expect(page).toHaveURL(sessionUrlPattern(target))
        }
      },
      { extra: [secondDirectory] },
    )
  } finally {
    await cleanupTestProject(secondDirectory)
  }
})
