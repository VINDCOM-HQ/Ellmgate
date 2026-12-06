import { test, expect } from "@playwright/test"
import {
  applyAdminSession,
  applyCommunitySession,
  applyWikiFixtureSession,
  hasAdminSession,
  hasCommunitySession,
  probeWikiFixture,
} from "./helpers/auth"

const WIKI_PATHS = [
  "/wiki",
  "/wiki/graph",
  "/wiki/review",
  "/wiki/audit",
  "/wiki/settings",
  "/wiki/policy",
  "/wiki/page/start",
  "/wiki/operations/lab",
] as const

test.describe("wiki Community-deny (Playwright)", () => {
  test("Community fixture/session denies wiki routes and does not render wiki bodies", async ({ browser, request }) => {
    const fixtureReady = await probeWikiFixture(request)
    test.skip(
      !fixtureReady && !hasCommunitySession(),
      "Start admin-console with E2E_WIKI_FIXTURE=1 (Playwright webServer does this) or set E2E_COMMUNITY_SESSION",
    )

    const context = await browser.newContext()
    const page = await context.newPage()
    if (fixtureReady) {
      const minted = await applyWikiFixtureSession(context, context.request, "community")
      expect(minted).not.toBeNull()
      expect(minted!.hiveMind).toBe(false)
    } else {
      await applyCommunitySession(context)
    }

    await page.goto("/wiki", { waitUntil: "domcontentloaded" })
    await expect(page.getByTestId("enterprise-required")).toBeVisible()
    await expect(page.getByTestId("enterprise-required")).toContainText("HiveMind")

    const home = await page.goto("/", { waitUntil: "domcontentloaded" })
    if (home && home.ok()) {
      const wikiNav = page.locator('a[href="/wiki"]')
      if ((await wikiNav.count()) > 0) {
        const lockedWiki = wikiNav.filter({
          has: page.locator('[aria-label*="Enterprise" i], [title*="Enterprise" i]'),
        })
        expect(await lockedWiki.count()).toBeGreaterThan(0)
      }
    }

    for (const path of WIKI_PATHS) {
      const response = await page.goto(path, { waitUntil: "domcontentloaded" })
      expect(response?.status(), path).toBe(403)
      await expect(page.getByTestId("enterprise-required")).toBeVisible()
      await expect(page.getByTestId("enterprise-required")).toContainText("HiveMind")
      await expect(page.getByRole("heading", { name: /Wiki|Graph|Review|Audit|Settings/i })).toHaveCount(0)
      const body = await page.locator("body").innerText()
      expect(body).not.toMatch(/enterprise-wiki-context|sectionKey|retrieval_index/i)
      expect(body).not.toMatch(/graph node|node label|audit row|settings payload/i)
      expect(body).not.toMatch(/"sections"\s*:/)
    }
    await context.close()
  })

  test("Enterprise fixture/session can open /wiki settings shell", async ({ browser, request }) => {
    const fixtureReady = await probeWikiFixture(request)
    test.skip(
      !fixtureReady && !hasAdminSession(),
      "Start admin-console with E2E_WIKI_FIXTURE=1 or set E2E_ADMIN_SESSION for entitled Enterprise wiki smoke",
    )

    const context = await browser.newContext()
    const page = await context.newPage()
    if (fixtureReady) {
      const minted = await applyWikiFixtureSession(context, context.request, "enterprise")
      expect(minted).not.toBeNull()
      expect(minted!.hiveMind).toBe(true)
    } else {
      await applyAdminSession(context)
    }

    const response = await page.goto("/wiki/settings", { waitUntil: "domcontentloaded" })
    expect(response?.status()).not.toBe(403)
    await expect(page.getByTestId("enterprise-required")).toHaveCount(0)
    await context.close()
  })
})
