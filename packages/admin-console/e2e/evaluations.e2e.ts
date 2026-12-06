import { test, expect } from "@playwright/test"
import { applyAdminSession, hasAdminSession } from "./helpers/auth"

test.describe("evaluations", () => {
  test("unauthenticated /evals redirects to login", async ({ page }) => {
    await page.goto("/evals")
    await expect(page).toHaveURL(/\/login/)
  })

  test("an unlicensed console shows the Enterprise card instead of the evaluations workspace", async ({ browser }) => {
    test.skip(!hasAdminSession(), "Set E2E_ADMIN_SESSION to run authenticated evaluations e2e")
    const context = await browser.newContext()
    await applyAdminSession(context)
    const page = await context.newPage()
    await page.goto("/evals", { waitUntil: "domcontentloaded" })
    await expect(page.getByTestId("enterprise-required")).toBeVisible()
    await expect(page.getByTestId("eval-execution-card")).toHaveCount(0)
    await context.close()
  })
})
