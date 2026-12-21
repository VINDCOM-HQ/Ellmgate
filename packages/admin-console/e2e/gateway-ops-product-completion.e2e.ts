import { test, expect } from "@playwright/test"
import { applyAdminSession, hasAdminSession } from "./helpers/auth"
import { openHydrated } from "./helpers/navigation"

test.describe("gateway ops product completion", () => {
  test("unauthenticated /gateway-ops redirects to login", async ({ page }) => {
    await page.goto("/gateway-ops")
    await expect(page).toHaveURL(/\/login/)
  })

  test("an unlicensed console shows the Enterprise card instead of Gateway Ops", async ({ browser }) => {
    test.skip(!hasAdminSession(), "Set E2E_ADMIN_SESSION to run authenticated Gateway Ops e2e")
    const context = await browser.newContext()
    await applyAdminSession(context)
    const page = await context.newPage()
    const response = await page.goto("/gateway-ops", { waitUntil: "domcontentloaded" })
    expect(response?.status()).toBe(403)
    await expect(page.getByTestId("enterprise-required")).toBeVisible()
    await expect(page.getByTestId("enterprise-required")).toContainText("Gateway Ops")
    await expect(page.getByTestId("gateway-ops-filters")).toHaveCount(0)
    await expect(page.getByTestId("gateway-ops-incompleteness")).toHaveCount(0)
    const body = await page.locator("body").innerText()
    expect(body).not.toMatch(/gateway_chat|Currently logged surfaces/i)
    await context.close()
  })

  test("licensed /gateway-ops shows coverage panel, gaps, filters, and no raw logs", async ({ browser }) => {
    test.skip(!hasAdminSession(), "Set E2E_ADMIN_SESSION to run authenticated Gateway Ops e2e")

    const context = await browser.newContext()
    await applyAdminSession(context)
    const page = await context.newPage()

    await openHydrated(page, "/gateway-ops")
    const unlicensed = await page.getByTestId("enterprise-required").isVisible()
    if (unlicensed) await context.close()
    test.skip(unlicensed, "Gateway Ops needs a console licensed for the gatewayRequestLog feature")
    await expect(page).toHaveURL(/\/gateway-ops/)
    await expect(page.getByRole("heading", { name: "Gateway Ops" })).toBeVisible()

    await expect(page.getByTestId("gateway-ops-incompleteness")).toBeVisible()
    await expect(page.getByTestId("gateway-ops-logged-surfaces")).toBeVisible()
    await expect(page.getByTestId("gateway-ops-logged-surface-gateway_chat")).toBeVisible()
    await expect(page.getByTestId("gateway-ops-logged-surface-gateway_chat_stream")).toBeVisible()
    await expect(page.getByTestId("gateway-ops-logged-surface-gateway_responses")).toBeVisible()
    await expect(page.getByTestId("gateway-ops-logged-surface-gateway_responses_stream")).toBeVisible()
    await expect(page.getByTestId("gateway-ops-logged-surface-gateway_embeddings")).toBeVisible()
    await expect(page.getByTestId("gateway-ops-open-gaps")).toBeVisible()
    await expect(page.getByTestId("gateway-ops-open-gap-responses_streaming")).toHaveCount(0)
    await expect(page.getByTestId("gateway-ops-open-gap-provider_wide_middleware")).toBeVisible()
    await expect(page.getByTestId("gateway-ops-open-gap-metrics_runtime")).toBeVisible()
    await expect(page.getByTestId("gateway-ops-out-of-scope-siem_export_enterprise")).toBeVisible()
    await expect(page.getByTestId("gateway-ops-raw-logs-unavailable")).toContainText(/raw logs are unavailable/i)
    await expect(page.getByTestId("gateway-ops-usage-separate")).toContainText(/\/usage/)
    await expect(page.getByTestId("gateway-ops-usage-deep-link")).toBeVisible()
    const metricsStatus = page.getByTestId("gateway-ops-metrics-status")
    if (await metricsStatus.count()) {
      await expect(metricsStatus).toContainText(/request-log aggregates|safe metrics status/i)
      await expect(page.getByTestId("gateway-ops-metrics-status-open")).toContainText(/remain open/i)
    }

    await expect(page.getByTestId("gateway-ops-filters")).toBeVisible()
    await expect(page.getByLabel("From")).toBeVisible()
    await expect(page.getByLabel("To")).toBeVisible()
    await expect(page.getByRole("button", { name: "Source", exact: true })).toBeVisible()
    await expect(page.getByRole("button", { name: "Provider", exact: true })).toBeVisible()
    await expect(page.getByRole("button", { name: "Outcome", exact: true })).toBeVisible()
    await expect(page.getByTestId("gateway-ops-filters-apply")).toBeVisible()

    const body = await page.locator("body").innerText()
    expect(body).toMatch(/partial coverage|coverage status/i)
    await expect(page.getByRole("table", { name: /raw log|request log/i })).toHaveCount(0)
    await expect(page.getByRole("link", { name: /drill ?down|replay/i })).toHaveCount(0)
    await expect(page.getByRole("button", { name: /drill ?down|replay/i })).toHaveCount(0)
    expect(body).not.toMatch(/prompt\s*:|completion\s*:|toolArgs|session_token/i)
    expect(body).not.toMatch(/igk_[A-Za-z0-9]{20,}/)
    expect(body).not.toMatch(/sk-[A-Za-z0-9_-]{16,}/)

    await page.getByRole("button", { name: "Outcome", exact: true }).click()
    await page.getByRole("option", { name: "ok", exact: true }).click()
    await page.getByTestId("gateway-ops-filters-apply").click()
    await expect(page).toHaveURL(/outcome=ok/)
    await expect(page.getByTestId("gateway-ops-filter-chips")).toBeVisible()
    await expect(page.getByTestId("gateway-ops-filter-chip-outcome")).toBeVisible()
    await expect(page.getByTestId("gateway-ops-filters-clear")).toBeVisible()

    const softState = page.getByTestId("gateway-ops-soft-state")
    if (await softState.count()) {
      await expect(page.getByTestId("gateway-ops-soft-what")).toBeVisible()
      await expect(page.getByTestId("gateway-ops-soft-safe")).toBeVisible()
      await expect(page.getByTestId("gateway-ops-soft-next")).toBeVisible()
    }

    await page.getByTestId("gateway-ops-filters-clear").click()
    await expect(page).toHaveURL(/\/gateway-ops\/?$/)
    await expect(page.getByTestId("gateway-ops-filter-chips")).toHaveCount(0)

    await page.getByTestId("gateway-ops-usage-deep-link").click()
    await expect(page).toHaveURL(/\/usage/)
    await context.close()
  })
})
