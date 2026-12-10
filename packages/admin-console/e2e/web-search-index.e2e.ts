import { test, expect, type Page, type Route } from "@playwright/test"
import { applyAdminSession, hasAdminSession } from "./helpers/auth"

type PolicyBody = Record<string, unknown>

const legacyPolicy: PolicyBody = {
  mode: "blocklist",
  blockedDomains: [],
  blockedCategories: [],
  allowedDomains: [],
  enabled: true,
  searchBackend: "searxng",
  searxngUrl: "http://searxng.internal:8080",
  enforcement: "enforce",
  recordSearchTerms: false,
  allowLocalServices: true,
}

type PolicyWrite = { body: PolicyBody; ifMatch: string | null }

async function mockWebSearchApi(page: Page, initial: PolicyBody): Promise<PolicyWrite[]> {
  const puts: PolicyWrite[] = []
  let current = initial
  let version = 1
  const etag = () => `"policy-v${version}"`
  await page.route("**/api/v1/web-search", async (route: Route) => {
    const request = route.request()
    if (request.method() === "PATCH") {
      const body = request.postDataJSON() as PolicyBody
      const ifMatch = (await request.headerValue("if-match")) ?? null
      puts.push({ body, ifMatch })
      if (ifMatch !== etag()) {
        await route.fulfill({
          status: 412,
          contentType: "application/json",
          body: JSON.stringify({
            error: { code: "precondition_failed", message: "The resource changed since it was read", status: 412 },
          }),
        })
        return
      }
      current = { ...current, ...body }
      version += 1
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { ETag: etag() },
      body: JSON.stringify({ data: current }),
    })
  })
  return puts
}

async function openWebAccessPage(page: Page): Promise<void> {
  await page.goto("/web-search", { waitUntil: "domcontentloaded" })
  await expect(page.getByRole("heading", { name: "Search index", exact: true })).toBeVisible()
}

test.describe("web access search index", () => {
  test("unauthenticated /web-search redirects to login", async ({ page }) => {
    await page.goto("/web-search")
    await expect(page).toHaveURL(/\/login/)
  })

  test.describe("authenticated", () => {
    test.skip(!hasAdminSession(), "Set E2E_ADMIN_SESSION to run authenticated Web Access e2e")

    test.beforeEach(async ({ context }) => {
      await applyAdminSession(context)
    })

    test("states that the organisation's Ellmgate search index is used and offers no way to choose another", async ({
      page,
    }) => {
      await mockWebSearchApi(page, legacyPolicy)
      await openWebAccessPage(page)

      await expect(page.getByTestId("search-index-summary")).toContainText("Ellmgate search index")
      await expect(page.getByLabel(/SearXNG/i)).toHaveCount(0)
      await expect(page.getByRole("textbox", { name: /search index|SearXNG/i })).toHaveCount(0)
      await expect(page.getByRole("button", { name: /Your own SearXNG instance/ })).toHaveCount(0)
      await expect(page.getByRole("button", { name: /Ellmgate search \(bundled\)/ })).toHaveCount(0)
      await expect(page.locator('input[type="url"]')).toHaveCount(0)
    })

    test("saving never sends a search index choice, even when the loaded policy still carries one", async ({
      page,
    }) => {
      const puts = await mockWebSearchApi(page, legacyPolicy)
      await openWebAccessPage(page)

      const saved = page.waitForRequest(
        (request) => request.url().endsWith("/api/v1/web-search") && request.method() === "PATCH",
      )
      await page.getByRole("button", { name: "Save Policy" }).click()
      await saved

      expect(puts).toHaveLength(1)
      expect(puts[0]?.ifMatch).toBe('"policy-v1"')
      expect(puts[0]?.body).not.toHaveProperty("searchBackend")
      expect(puts[0]?.body).not.toHaveProperty("searxngUrl")
      await expect(page.getByText("Web search policy saved successfully.")).toBeVisible()
    })
  })
})
