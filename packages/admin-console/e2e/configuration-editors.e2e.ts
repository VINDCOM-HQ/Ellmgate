import { test, expect, type Page } from "@playwright/test"
import { applyAdminSession, hasAdminSession } from "./helpers/auth"

const ID = "e2e00000-0000-4000-8000-0000000000e1"
const plugin = {
  id: ID, name: "fixture-plugin", description: "Keep description", enabled: false,
  manifest: { apiVersion: "ellmgate.plugin/v1", name: "fixture-plugin", tools: [] },
  allowedHosts: ["api.example.test"], secrets: { api_key: "••••••" },
}
const policy = {
  id: ID, name: "Fixture policy", type: "tool", priority: 17, enabled: false,
  roleIds: [], userIds: [], rules: [{ ruleId: "fixture-rule", permission: "bash", pattern: "*", action: "deny" }],
  controls: [], onBlock: "inherit",
}
const sandbox = {
  id: ID, scope: "hostname", scopeId: "fixture-host", mode: "strict", allowNetwork: false,
  allowHosts: ["api.example.test"], allowPaths: ["/srv/fixture"], reason: "Keep reason",
}
const elevated = {
  id: ID, mode: "approve", people: { kind: "anyone" }, devices: { kind: "any" },
  requireHardwareKey: true, expiresAt: null, note: "Keep note", enabled: false, appliesOnEveryDevice: true,
}
const cases = [
  { route: "declarative-plugins", fixture: plugin, create: "Add Plugin", save: "Update Plugin", field: "#dp-description", value: "Keep description", key: "description" },
  { route: "policies", fixture: policy, create: "Create Policy", save: "Update Policy", field: "#policy-name", value: "Fixture policy", key: "name" },
  { route: "sandbox-policies", fixture: sandbox, create: "Create Policy", save: "Update Policy", field: "#reason", value: "Keep reason", key: "reason" },
  { route: "elevated-execution", fixture: elevated, create: "New entry", save: "Save entry", field: "#elevated-note", value: "Keep note", key: "note" },
] as const

type Write = { method: string; body: Record<string, unknown> }

async function fixtures(page: Page, routeName: string, fixture: object, writes: Write[], reject = false) {
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === `/api/v1/${routeName}` || path === `/api/v1/${routeName}/${ID}`) {
      if (request.method() === "GET") {
        await route.fulfill({ json: { data: [fixture] } })
      } else {
        writes.push({ method: request.method(), body: request.postDataJSON() as Record<string, unknown> })
        await route.fulfill({ status: reject ? 400 : 200, json: reject ? { error: { message: "Fixture validation rejected this configuration" } } : { data: fixture } })
      }
      return
    }
    if (path === "/api/v1/elevated-execution/targets") {
      await route.fulfill({ json: { data: { users: [], roles: [], devices: [], groups: [] } } })
      return
    }
    if (request.method() !== "GET") { await route.abort(); return }
    if (path === "/api/v1/users" || path === "/api/v1/roles") {
      await route.fulfill({ json: { data: [] } })
      return
    }
    await route.continue()
  })
}

for (const item of cases) {
  test.describe(`${item.route} full-page configuration`, () => {
    test.beforeEach(async ({ context }) => {
      test.skip(!hasAdminSession(), "Requires an authenticated isolated browser session")
      await applyAdminSession(context)
    })

    test("opens create from the list and cancels without writes", async ({ page }) => {
      const writes: Write[] = []
      await fixtures(page, item.route, item.fixture, writes)
      const loaded = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/v1/${item.route}` && response.ok())
      await page.goto(`/${item.route}`)
      await loaded
      await page.getByRole("button", { name: item.create, exact: true }).click()
      await expect(page).toHaveURL(new RegExp(`/${item.route}/new$`))
      await expect(page.getByRole("navigation", { name: "Configuration sections" })).toBeVisible()
      await expect(page.getByRole("dialog")).toHaveCount(0)
      await page.getByRole("button", { name: "Cancel", exact: true }).click()
      await expect(page).toHaveURL(new RegExp(`/${item.route}$`))
      expect(writes).toEqual([])
    })

    test("loads a direct edit, protects a draft, saves unchanged settings at narrow width", async ({ page }) => {
      const writes: Write[] = []
      await fixtures(page, item.route, item.fixture, writes)
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(`/${item.route}/${ID}/edit`)
      await expect(page.locator(item.field)).toHaveValue(item.value)
      if (item.route === "elevated-execution") {
        await page.getByRole("navigation", { name: "Configuration sections" }).getByRole("button", { name: "Details" }).click()
      }
      await page.locator(item.field).fill("Updated fixture")
      page.once("dialog", (dialog) => dialog.dismiss())
      await page.getByRole("button", { name: "Cancel", exact: true }).click()
      await expect(page.locator(item.field)).toHaveValue("Updated fixture")
      await expect(page).toHaveURL(new RegExp(`/${ID}/edit$`))
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      await page.getByRole("button", { name: item.save, exact: true }).click()
      await expect.poll(() => writes.length).toBe(1)
      expect(writes[0]?.body[item.key]).toBe("Updated fixture")
      if (item.route === "declarative-plugins") {
        expect(writes[0]?.body.secrets).toBeUndefined()
        expect(writes[0]?.body.allowedHosts).toEqual(plugin.allowedHosts)
        expect(writes[0]?.body.manifest).toEqual(plugin.manifest)
        expect(writes[0]?.body.enabled).toBe(false)
      }
      if (item.route === "policies") {
        expect(writes[0]?.body.rules).toEqual(policy.rules)
        expect(writes[0]?.body.priority).toBe(17)
        expect(writes[0]?.body.enabled).toBe(false)
      }
      if (item.route === "sandbox-policies") {
        expect(writes[0]?.body).toMatchObject({ mode: "strict", allowNetwork: false, allowHosts: sandbox.allowHosts, allowPaths: sandbox.allowPaths, scopeId: "fixture-host" })
      }
      if (item.route === "elevated-execution") {
        expect(writes[0]?.body).toMatchObject({ mode: "approve", requireHardwareKey: true, people: elevated.people, devices: elevated.devices, enabled: false })
      }
      await expect(page).toHaveURL(new RegExp(`/${item.route}$`))
    })

    test("keeps the draft when the API rejects a save", async ({ page }) => {
      const writes: Write[] = []
      await fixtures(page, item.route, item.fixture, writes, true)
      await page.goto(`/${item.route}/${ID}/edit`)
      await expect(page.locator(item.field)).toHaveValue(item.value)
      if (item.route === "elevated-execution") {
        await page.getByRole("navigation", { name: "Configuration sections" }).getByRole("button", { name: "Details" }).click()
      }
      await page.locator(item.field).fill("Rejected fixture")
      await page.getByRole("button", { name: item.save, exact: true }).click()
      await expect.poll(() => writes.length).toBe(1)
      await expect(page.locator(item.field)).toHaveValue("Rejected fixture")
      await expect(page).toHaveURL(new RegExp(`/${ID}/edit$`))
    })
  })
}
