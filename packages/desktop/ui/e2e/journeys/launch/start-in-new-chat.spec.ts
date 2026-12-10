import { test, expect } from "../../support/harness"
import { composer } from "../../pages/composer"
import { openSidebar } from "../../pages/sidebar"
import { sessionLink } from "../../support/dom-hooks"
import { engineClient, homeFolder, sessionRoute, workspaceSlug } from "../../support/engine"
import { sessionIdFromUrl, sessionUrlPattern } from "../../support/routes"
import { withSession } from "../../support/sessions"

test("the app opens on a new chat in the home folder, not in the last project", async ({ page, inScratchProject }) => {
  const home = await homeFolder()

  await inScratchProject(async ({ routeSlug }) => {
    await expect(page).toHaveURL(sessionUrlPattern(routeSlug))
    await page.goto("/")

    await expect(page).toHaveURL(sessionUrlPattern(workspaceSlug(home)))
    expect(sessionIdFromUrl(page.url())).toBeUndefined()
    await expect(composer(page)).toBeVisible()
  })
})

test("chats in a folder not opened since launch are listed in the sidebar", async ({ page, inScratchProject }) => {
  await page.setViewportSize({ width: 1400, height: 900 })
  const home = await homeFolder()
  const homeEngine = engineClient(home)

  await withSession(homeEngine, `e2e unopened chat ${Date.now()}`, async (chat) => {
    await inScratchProject(
      async ({ root }) => {
        await page.goto(sessionRoute(root))
        await expect(composer(page)).toBeVisible()
        await openSidebar(page)

        await expect(page.locator(sessionLink(chat.id)).first()).toBeVisible()
      },
      { extra: [home] },
    )
  })
})
