import type { Page } from "@playwright/test"
import { test, expect } from "../../support/harness"
import { confirmInDialog } from "../../pages/dialogs"
import { chooseMenuItem } from "../../pages/menus"
import { openSessionActions, sessionHeading, sessionScroller } from "../../pages/session-header"
import { openSidebar } from "../../pages/sidebar"
import { dom, sessionRow } from "../../support/dom-hooks"
import { seedUserMessage, sessionSnapshot, withSession, type TestSession } from "../../support/sessions"
import type { EngineClient } from "../../support/engine"

const ENGINE_WAIT = { timeout: 30_000 }

async function withOpenedSession(
  engine: EngineClient,
  openSession: (sessionId?: string) => Promise<void>,
  title: string,
  run: (session: TestSession) => Promise<void>,
) {
  await withSession(engine, title, async (session) => {
    await seedUserMessage(engine, session.id, "e2e seed")
    await openSession(session.id)
    await run(session)
  })
}

async function expectGoneFromSidebar(page: Page, sessionId: string) {
  await openSidebar(page)
  await expect(page.locator(sessionRow(sessionId))).toHaveCount(0)
}

test.describe("session header actions", () => {
  test("the header menu renames the session", async ({ page, engine, openSession }) => {
    const stamp = Date.now()
    const renamed = `e2e renamed ${stamp}`

    await withOpenedSession(engine, openSession, `e2e rename test ${stamp}`, async ({ id }) => {
      await chooseMenuItem(await openSessionActions(page, id), /rename/i)

      const field = sessionScroller(page).locator(dom.inlineField).first()
      await expect(field).toBeVisible()
      await field.fill(renamed)
      await field.press("Enter")
      await expect(sessionHeading(page)).toContainText(renamed)
    })
  })

  test("the header menu archives the session", async ({ page, engine, openSession }) => {
    await withOpenedSession(engine, openSession, `e2e archive test ${Date.now()}`, async ({ id }) => {
      await chooseMenuItem(await openSessionActions(page, id), /archive/i)

      await expect.poll(async () => (await sessionSnapshot(engine, id))?.archivedAt, ENGINE_WAIT).not.toBeUndefined()
      await expectGoneFromSidebar(page, id)
    })
  })

  test("the header menu deletes the session after confirmation", async ({ page, engine, openSession }) => {
    await withOpenedSession(engine, openSession, `e2e delete test ${Date.now()}`, async ({ id }) => {
      await chooseMenuItem(await openSessionActions(page, id), /delete/i)
      await confirmInDialog(page, /delete/i)

      await expect.poll(async () => (await sessionSnapshot(engine, id))?.id, ENGINE_WAIT).toBeUndefined()
      await expectGoneFromSidebar(page, id)
    })
  })
})
