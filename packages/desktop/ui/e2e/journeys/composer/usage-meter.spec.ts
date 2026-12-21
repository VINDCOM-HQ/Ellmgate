import { test, expect } from "../../support/harness"
import { submitComposer } from "../../pages/composer"
import { openContextUsage } from "../../pages/context-usage"
import { dom } from "../../support/dom-hooks"
import { seedUserMessage, sessionHasSummary, sessionReplyText, uniqueLabel, withSession } from "../../support/sessions"
import { COMPACTION_CONFIRMED, COMPACTION_FIRST_PROMPT, COMPACTION_FOLLOWUP } from "../../support/compaction-turn"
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
    const marker = "E2E_CONTEXT_BEFORE_SUMMARY"
    await submitComposer(page, COMPACTION_FIRST_PROMPT)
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
    await expect(page.locator('[data-slot="compaction-notice"]')).toBeVisible()
    await submitComposer(page, COMPACTION_FOLLOWUP)
    await expect.poll(() => sessionReplyText(engine, id), { timeout: REPLY_TIMEOUT }).toContain(COMPACTION_CONFIRMED)
  })
})


test("a refused compaction reports the failure and preserves the conversation", async ({ page, engine, openSession }) => {
  await withSession(engine, uniqueLabel("refused compaction"), async ({ id }) => {
    await seedUserMessage(engine, id, "Keep this note.")
    await openSession(id)
    await page.route(`**/sessions/${id}/compactions`, (route) => route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "conflict", message: "Session busy", status: 409 } }),
    }))
    const panel = await openContextUsage(page)
    await panel.locator(dom.contextCompact).click()
    await expect(page.getByText(en["shared.state.requestFailed"], { exact: true })).toBeVisible()
    await expect(page.locator('[data-slot="compaction-notice"]')).toHaveCount(0)
    await expect(page.getByText("Keep this note.", { exact: true })).toBeVisible()
  })
})
