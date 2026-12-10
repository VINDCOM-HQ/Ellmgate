import { existsSync } from "node:fs"
import { join } from "node:path"
import { test, expect } from "@playwright/test"
import { License } from "@vindcom/platform-core/schemas/license"
import { applyCommunitySession, applyWikiFixtureSession, hasCommunitySession, probeWikiFixture } from "./helpers/auth"

const ROUTES_DIR = join(import.meta.dirname, "..", "src", "routes")

const MOUNTED_ROUTES = License.ENTERPRISE_NAV_ROUTES.filter(
  (route) => !existsSync(join(ROUTES_DIR, ...route.href.split("/").filter(Boolean))),
)

const UNCLAIMED_API_PATH = "/api/v1/enterprise-extension-probe"

test.describe("Enterprise feature Community-deny (Playwright)", () => {
  test("a Community session gets the Enterprise feature card on every mounted Enterprise route", async ({
    browser,
    request,
  }) => {
    const fixtureReady = await probeWikiFixture(request)
    test.skip(
      !fixtureReady && !hasCommunitySession(),
      "Start admin-console with E2E_WIKI_FIXTURE=1 (Playwright webServer does this) or set E2E_COMMUNITY_SESSION",
    )
    expect(MOUNTED_ROUTES.length).toBeGreaterThan(0)

    const context = await browser.newContext()
    const page = await context.newPage()
    if (fixtureReady) {
      const minted = await applyWikiFixtureSession(context, context.request, "community")
      expect(minted).not.toBeNull()
      expect(minted!.enterprise).toBe(false)
    } else {
      await applyCommunitySession(context)
    }

    for (const route of MOUNTED_ROUTES) {
      const response = await page.goto(route.href, { waitUntil: "domcontentloaded" })
      expect(response?.status(), route.href).toBe(403)
      await expect(page.getByTestId("enterprise-required")).toBeVisible()
      await expect(page.getByTestId("enterprise-required")).toContainText(License.featureLabelOf(route.feature))
    }

    const api = await context.request.get(UNCLAIMED_API_PATH)
    expect(api.status()).toBe(404)
    await context.close()
  })
})
