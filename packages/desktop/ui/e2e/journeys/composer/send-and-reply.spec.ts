import { test, expect } from "../../support/harness"
import { submitComposer } from "../../pages/composer"
import { dom } from "../../support/dom-hooks"
import { sessionIdFromUrl } from "../../support/routes"
import { deleteSession, sessionReplyText } from "../../support/sessions"

const REPLY_TIMEOUT = 90_000

test("a sent prompt gets an assistant reply", async ({ page, engine, openSession }) => {
  test.setTimeout(120_000)

  let uncaught: readonly string[] = []
  const recordError = (error: Error) => {
    uncaught = [...uncaught, error.message]
  }
  page.on("pageerror", recordError)

  await openSession()
  const marker = `E2E_OK_${Date.now()}`
  await submitComposer(page, `Reply with exactly: ${marker}`)

  await expect(page).toHaveURL(/\/session\/[^/?#]+/, { timeout: 30_000 })
  const sessionId = sessionIdFromUrl(page.url())
  if (!sessionId) throw new Error(`No session id in ${page.url()}`)

  try {
    await expect.poll(() => sessionReplyText(engine, sessionId), { timeout: REPLY_TIMEOUT }).toContain(marker)
    const reply = page.locator(dom.turnSummary).filter({ hasText: marker }).first()
    await expect(reply).toBeVisible({ timeout: REPLY_TIMEOUT })
  } finally {
    page.off("pageerror", recordError)
    await deleteSession(engine, sessionId)
  }

  expect(uncaught, `Page error(s):\n${uncaught.join("\n")}`).toEqual([])
})
