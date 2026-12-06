import type { Page } from "@playwright/test"
import { test, expect } from "../../support/harness"
import { composer } from "../../pages/composer"
import { openSidebar } from "../../pages/sidebar"
import { sessionLink } from "../../support/dom-hooks"
import { sessionUrlPattern } from "../../support/routes"
import { withSessions } from "../../support/sessions"

async function expectOnSession(page: Page, slug: string, sessionId: string) {
  await expect(page).toHaveURL(sessionUrlPattern(slug, sessionId))
  await expect(composer(page)).toBeVisible()
}

async function pressHistoryButton(page: Page, name: "Back" | "Forward") {
  const button = page.getByRole("button", { name })
  await expect(button).toBeVisible()
  await expect(button).toBeEnabled()
  await button.click()
}

test("titlebar Back and Forward walk the session history", async ({
  page,
  worktreeSlug: slug,
  engine,
  openSession,
}) => {
  await page.setViewportSize({ width: 1400, height: 800 })
  const stamp = Date.now()
  const titles = [`e2e titlebar history 1 ${stamp}`, `e2e titlebar history 2 ${stamp}`]

  await withSessions(engine, titles, async ([first, second]) => {
    await openSession(first.id)
    await openSidebar(page)

    const link = page.locator(sessionLink(second.id)).first()
    await expect(link).toBeVisible()
    await link.scrollIntoViewIfNeeded()
    await link.click()
    await expectOnSession(page, slug, second.id)

    await pressHistoryButton(page, "Back")
    await expectOnSession(page, slug, first.id)

    await pressHistoryButton(page, "Forward")
    await expectOnSession(page, slug, second.id)
  })
})
