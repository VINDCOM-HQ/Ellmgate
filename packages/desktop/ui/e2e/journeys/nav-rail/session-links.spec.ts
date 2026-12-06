import { test, expect } from "../../support/harness"
import { composer } from "../../pages/composer"
import { openSidebar } from "../../pages/sidebar"
import { sessionLink } from "../../support/dom-hooks"
import { sessionUrlPattern } from "../../support/routes"
import { withSessions } from "../../support/sessions"

test("a sidebar session link opens that session and marks it active", async ({
  page,
  worktreeSlug: slug,
  engine,
  openSession,
}) => {
  const stamp = Date.now()
  const titles = [`e2e sidebar nav 1 ${stamp}`, `e2e sidebar nav 2 ${stamp}`]

  await withSessions(engine, titles, async ([start, destination]) => {
    await openSession(start.id)
    await openSidebar(page)

    const link = page.locator(sessionLink(destination.id)).first()
    await expect(link).toBeVisible()
    await link.scrollIntoViewIfNeeded()
    await link.click()

    await expect(page).toHaveURL(sessionUrlPattern(slug, destination.id))
    await expect(composer(page)).toBeVisible()
    await expect(link).toHaveClass(/\bactive\b/)
  })
})
