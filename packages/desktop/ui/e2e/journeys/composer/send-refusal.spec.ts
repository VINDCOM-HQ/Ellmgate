import type { Page, Route } from "@playwright/test"
import { test, expect } from "../../support/harness"
import { composer, submitComposer } from "../../pages/composer"
import { dialogs } from "../../pages/dialogs"
import { dom } from "../../support/dom-hooks"
import { uniqueLabel, withSession } from "../../support/sessions"
import { offerTestModels } from "../../support/offered-models"
import { en } from "../../support/ui-strings"

const SEND_ROUTE = "**/api/v1/sessions/*/turns"

async function refuseSends(page: Page, status: number, error: Record<string, unknown>): Promise<void> {
  await page.route(SEND_ROUTE, async (route: Route) => {
    if (route.request().method() !== "POST") return route.fallback()
    const body = JSON.stringify({ error: { ...error, status } })
    return route.fulfill({
      status,
      contentType: "application/json",
      headers: { "x-ellmgate-error-code": String(error.code) },
      body,
    })
  })
}

function noticeContaining(page: Page, text: string) {
  return page.locator(dom.notice).filter({ hasText: text })
}

test.describe("send refusals from the engine", () => {
  test.beforeEach(async ({ page }) => {
    await offerTestModels(page)
  })

  test("model_not_available shows a safe notice with a choose-model action", async ({ page, engine, openSession }) => {
    await withSession(engine, uniqueLabel("e2e model refusal"), async ({ id }) => {
      await refuseSends(page, 409, {
        code: "model_not_available",
        message: "secret-model-name is not offered",
        details: { suggestions: [{ providerId: "not-offered", modelId: "hidden" }] },
      })
      await openSession(id)
      await submitComposer(page, "hello")

      const notice = noticeContaining(page, en["compose.blocked.model.title"])
      await expect(notice).toBeVisible()
      await expect(notice).not.toContainText("secret-model-name")
      await expect(composer(page)).toContainText("hello")

      await notice.getByRole("button", { name: en["models.gone.pick"] }).click()
      await expect(dialogs(page).filter({ hasText: en["models.picker.heading"] })).toBeVisible()
    })
  })

  test("config_pending reloads configuration and reopens sending", async ({ page, engine, openSession }) => {
    await withSession(engine, uniqueLabel("e2e config pending"), async ({ id }) => {
      await refuseSends(page, 503, { code: "config_pending", message: "internal detail" })
      await openSession(id)
      await submitComposer(page, "hello")

      const notice = noticeContaining(page, en["compose.blocked.config.title"])
      await expect(notice).toBeVisible()
      await expect(notice).not.toContainText("internal detail")

      const gate = page.locator(dom.sendBlocked)
      await expect(gate).toHaveAttribute("role", "status")
      await expect(gate).toHaveText("", { timeout: 20_000 })
      await expect(composer(page)).toContainText("hello")
      await expect(page.locator('form button[type="submit"]')).toBeEnabled()
    })
  })

  test("repeated refusals in one session keep a single notice", async ({ page, engine, openSession }) => {
    await withSession(engine, uniqueLabel("e2e refusal dedupe"), async ({ id }) => {
      await refuseSends(page, 409, { code: "model_not_available", message: "x" })
      await openSession(id)
      await submitComposer(page, " again")

      const notices = noticeContaining(page, en["compose.blocked.model.title"])
      await expect(notices).toHaveCount(1)
      await composer(page).click()
      await page.keyboard.press("Enter")
      await expect(notices).toHaveCount(1)
    })
  })
})
