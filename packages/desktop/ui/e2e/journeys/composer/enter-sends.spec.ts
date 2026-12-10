import { test, expect } from "../../support/harness"
import { composer, submitComposer } from "../../pages/composer"
import { dom } from "../../support/dom-hooks"
import { sessionIdFromUrl } from "../../support/routes"
import { deleteSession } from "../../support/sessions"
import { en } from "../../support/ui-strings"

const SUBMIT_TIMEOUT = 30_000
const SUBMIT_REFUSALS = [
  en["compose.needsSetup.title"],
  en["compose.wait.loading.title"],
  en["compose.blocked.config.title"],
] as const

test("Enter sends a prompt that ends in an @ word with nothing to mention", async ({ page, engine, openSession }) => {
  await openSession()
  await submitComposer(page, `Mail the summary to someone@nowhere-${Date.now()}.invalid`)

  const sent = () => Boolean(sessionIdFromUrl(page.url()))
  const refused = () =>
    page
      .locator(dom.notice)
      .filter({ hasText: new RegExp(SUBMIT_REFUSALS.join("|")) })
      .first()
      .isVisible()
  await expect.poll(async () => sent() || (await refused()), { timeout: SUBMIT_TIMEOUT }).toBe(true)

  const sessionId = sessionIdFromUrl(page.url())
  if (sessionId) await deleteSession(engine, sessionId)
  await expect(composer(page)).toBeVisible()
})
