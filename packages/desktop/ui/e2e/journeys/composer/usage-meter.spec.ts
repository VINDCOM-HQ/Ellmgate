import { test, expect } from "../../support/harness"
import { submitComposer } from "../../pages/composer"
import { openContextUsage } from "../../pages/context-usage"
import { dom } from "../../support/dom-hooks"
import { seedUserMessage, sessionHasSummary, sessionReplyText, uniqueLabel, withSession } from "../../support/sessions"
import { en } from "../../support/ui-strings"

const REPLY_TIMEOUT = 110_000

test("the composer usage meter opens the context popover", async ({ page, engine, openSession }) => {
  await withSession(engine, uniqueLabel("e2e smoke context"), async ({ id }) => {
    await seedUserMessage(engine, id, "seed context")
    await openSession(id)

    const panel = await openContextUsage(page)
    await expect(panel).toContainText(en["usage.popover.heading"])
    await expect(panel.locator(dom.contextUsageEmpty)).toHaveText(en["usage.popover.empty"])
    await expect(panel.locator(dom.contextCompact)).toBeEnabled()
    await expect(page.locator(dom.contentTabs).getByRole("tab", { name: "Context" })).toHaveCount(0)

    await page.keyboard.press("Escape")
    await expect(panel).toBeHidden()
  })
})

test("after a reply the context popover counts tokens and Compact summarises the session", async ({
  page,
  engine,
  openSession,
}) => {
  test.setTimeout(240_000)
  await withSession(engine, uniqueLabel("e2e context compact"), async ({ id }) => {
    await openSession(id)
    const marker = `E2E_CTX_${Date.now()}`
    await submitComposer(page, `Reply with exactly: ${marker}`)
    await expect.poll(() => sessionReplyText(engine, id), { timeout: REPLY_TIMEOUT }).toContain(marker)
    await expect(page.locator(dom.turnSummary).filter({ hasText: marker }).first()).toBeVisible({
      timeout: REPLY_TIMEOUT,
    })

    const panel = await openContextUsage(page)
    await expect(panel.locator(dom.contextUsageTokens)).toHaveText(/ of 128,000 tokens$/)
    await expect(panel.locator(dom.contextUsageSplit)).toBeVisible()

    const compaction = page.waitForResponse(
      (response) => response.request().method() === "POST" && response.url().endsWith(`/sessions/${id}/compactions`),
    )
    await panel.locator(dom.contextCompact).click()
    await expect(panel).toBeHidden()
    expect((await compaction).ok()).toBe(true)
    await expect.poll(() => sessionHasSummary(engine, id), { timeout: REPLY_TIMEOUT }).toBe(true)
  })
})
