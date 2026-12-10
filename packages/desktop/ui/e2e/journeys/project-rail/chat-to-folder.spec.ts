import { test, expect } from "../../support/harness"
import { composer } from "../../pages/composer"
import { dom } from "../../support/dom-hooks"
import { dialogs, searchBox } from "../../pages/dialogs"
import { browserEngineUrl, engineClient, homeFolder, sessionRoute } from "../../support/engine"
import { directoryFromSlug, projectSlugFromUrl } from "../../support/routes"
import { withSession } from "../../support/sessions"
import { cleanupTestProject, createTestProject } from "../../support/scratch-projects"
import { seedWorkspaceState } from "../../support/browser-storage"

const forwardSlashes = (path: string) => path.replaceAll("\\", "/")

const openedFolder = (url: string) => {
  const slug = projectSlugFromUrl(url)
  return slug ? directoryFromSlug(slug) : ""
}

test("picking a folder from a chat opens a new session there and the app keeps responding", async ({ page }) => {
  const home = await homeFolder()
  const folder = await createTestProject()
  try {
    await seedWorkspaceState(page, { directories: [home], origins: ["local", browserEngineUrl] })
    await withSession(engineClient(home), `e2e chat to folder ${Date.now()}`, async (chat) => {
      await page.goto(sessionRoute(home, chat.id))
      await expect(composer(page)).toBeVisible()

      await page.locator(dom.promptDirectory).click()
      const chooser = dialogs(page)
      await expect(chooser).toBeVisible()
      const typed = forwardSlashes(folder)
      const leaf = typed.split("/").pop() ?? typed
      await searchBox(chooser).fill(typed)
      await chooser.locator(dom.pickerRow).filter({ hasText: leaf }).first().click()

      await expect.poll(() => forwardSlashes(openedFolder(page.url()))).toBe(typed)
      await expect(page).toHaveURL(/\/session(?:[/?#]|$)/)
      await expect(composer(page)).toBeVisible()
      const health = await engineClient(folder).getWorkspacePaths()
      expect(health.data?.data.workspacePath).toBeTruthy()
    })
  } finally {
    await cleanupTestProject(folder)
  }
})
