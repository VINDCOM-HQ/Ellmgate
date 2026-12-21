import { test, expect } from "../../support/harness"
import { confirmInDialog } from "../../pages/dialogs"
import { openSidebar } from "../../pages/sidebar"
import { sessionRow } from "../../support/dom-hooks"
import { sessionSnapshot, withSessions } from "../../support/sessions"

const ENGINE_WAIT = { timeout: 30_000 }

test("the sidebar session menu offers Delete, which removes it after confirmation", async ({
  page,
  engine,
  openSession,
}) => {
  const stamp = Date.now()
  const titles = [`e2e sidebar keep ${stamp}`, `e2e sidebar delete ${stamp}`]

  await withSessions(engine, titles, async ([kept, deleted]) => {
    await openSession(kept.id)
    await openSidebar(page)

    const row = page.locator(sessionRow(deleted.id)).first()
    await expect(row).toBeVisible()
    await row.getByRole("button", { name: "More actions" }).click()
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click()
    await confirmInDialog(page, /delete/i)

    await expect.poll(async () => (await sessionSnapshot(engine, deleted.id))?.id, ENGINE_WAIT).toBeUndefined()
    await expect(page.locator(sessionRow(deleted.id))).toHaveCount(0)
    await expect(page.locator(sessionRow(kept.id)).first()).toBeVisible()
  })
})
