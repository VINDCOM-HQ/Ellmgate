import { test, expect } from "../../support/harness"
import { releaseFocus } from "../../pages/dialogs"
import { projectSwitcher } from "../../pages/projects"
import { sessionUrlPattern } from "../../support/routes"
import { cleanupTestProject, createTestProject } from "../../support/scratch-projects"
import { workspaceSlug } from "../../support/engine"

test("the project rail switches between two open projects", async ({ page, inScratchProject }) => {
  await page.setViewportSize({ width: 1400, height: 800 })
  const secondDirectory = await createTestProject()

  try {
    await inScratchProject(
      async ({ routeSlug }) => {
        await releaseFocus(page)

        for (const target of [workspaceSlug(secondDirectory), routeSlug]) {
          const switcher = projectSwitcher(page, target)
          await expect(switcher).toBeVisible()
          await switcher.click()
          await expect(page).toHaveURL(sessionUrlPattern(target))
        }
      },
      { extra: [secondDirectory] },
    )
  } finally {
    await cleanupTestProject(secondDirectory)
  }
})
