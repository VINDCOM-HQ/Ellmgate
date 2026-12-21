import { test, expect, type Browser, type Page, type Route } from "@playwright/test"
import { applyAdminSession, hasAdminSession } from "./helpers/auth"

const ENTRY_ID = "e2e00000-0000-4000-8000-0000000000e1"
const USER_ID = "e2e00000-0000-4000-8000-0000000000a1"
const ROLE_ID = "e2e00000-0000-4000-8000-0000000000b1"
const DEVICE_ID = "e2e00000-0000-4000-8000-0000000000d1"
const GROUP_ID = "e2e00000-0000-4000-8000-0000000000c1"

type State = {
  readonly created: Array<Record<string, unknown>>
  readonly deleted: string[]
}

function storedEntry() {
  return {
    id: ENTRY_ID,
    mode: "allow",
    people: { kind: "anyone" },
    devices: { kind: "any" },
    requireHardwareKey: false,
    expiresAt: null,
    note: "Build fleet",
    enabled: true,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    createdBy: null,
    updatedBy: null,
    appliesOnEveryDevice: true,
  }
}

const TARGETS = {
  users: [{ id: USER_ID, displayName: "Avery Operator", email: "avery@e2e.test" }],
  roles: [{ id: ROLE_ID, name: "Server operators" }],
  devices: [
    {
      id: DEVICE_ID,
      hostname: "build-01",
      platform: "linux",
      makProtection: "tpm",
      tokenId: GROUP_ID,
      scope: "machine",
      lastHeartbeatAt: null,
    },
  ],
  groups: [{ id: GROUP_ID, label: "Build servers", tokenClass: "bulk" }],
}

const REPORTS = {
  devices: [
    {
      registrationId: "e2e00000-0000-4000-8000-0000000000f1",
      userId: USER_ID,
      userName: "Avery Operator",
      userEmail: "avery@e2e.test",
      hostname: "build-01",
      agentType: "tui",
      kinds: ["root"],
      reportedAt: "2026-12-09T08:00:00.000Z",
      activationId: DEVICE_ID,
      mode: "refuse",
      decidedBy: null,
    },
  ],
  refusals: [
    {
      id: "e2e00000-0000-4000-8000-0000000000f2",
      at: "2026-12-09T08:05:00.000Z",
      userEmail: "avery@e2e.test",
      toolName: "bash",
      agentType: "tui",
      activationId: DEVICE_ID,
      deviceHostname: "build-01",
    },
  ],
}

async function mockApi(page: Page, state: State) {
  await page.route("**/api/v1/elevated-execution", async (route: Route) => {
    if (route.request().method() === "POST") {
      state.created.push(route.request().postDataJSON() as Record<string, unknown>)
      await route.fulfill({ status: 201, json: { data: storedEntry() } })
      return
    }
    await route.fulfill({ json: { data: [storedEntry()] } })
  })
  await page.route(`**/api/v1/elevated-execution/${ENTRY_ID}`, async (route: Route) => {
    if (route.request().method() === "DELETE") state.deleted.push(ENTRY_ID)
    await route.fulfill({ status: 204, body: "" })
  })
  await page.route("**/api/v1/elevated-execution/targets", (route: Route) => route.fulfill({ json: { data: TARGETS } }))
  await page.route("**/api/v1/elevated-execution/reports", (route: Route) => route.fulfill({ json: { data: REPORTS } }))
  await page.route("**/api/v1/elevated-execution/effective?*", (route: Route) =>
    route.fulfill({ json: { data: { mode: "allow", decidedBy: ENTRY_ID, warnings: [] } } }),
  )
}

async function openPage(browser: Browser, state: State) {
  const context = await browser.newContext()
  await applyAdminSession(context)
  const page = await context.newPage()
  await mockApi(page, state)
  await page.goto("/elevated-execution", { waitUntil: "domcontentloaded" })
  await expect(page.getByTestId("elevated-entry-row").first()).toContainText("Build fleet")
  return { context, page }
}

test.describe("Elevated execution", () => {
  test("unauthenticated elevated execution redirects to login", async ({ page }) => {
    await page.goto("/elevated-execution")
    await expect(page).toHaveURL(/\/login/)
  })

  test("explains the default, lists entries, devices running elevated and refusals", async ({ browser }) => {
    test.skip(!hasAdminSession(), "Set E2E_ADMIN_SESSION to run the authenticated elevated execution e2e")
    const { context, page } = await openPage(browser, { created: [], deleted: [] })
    await expect(page.getByTestId("elevated-default")).toContainText("Refuse is the default")
    await expect(page.getByTestId("elevated-entry-row").first()).toContainText("Applies on every device they use")
    await page.getByText("Devices running elevated and recent refusals", { exact: true }).click()
    await expect(page.getByTestId("elevated-devices")).toContainText("build-01")
    await expect(page.getByTestId("elevated-devices")).toContainText("bash")
    await context.close()
  })

  test("creates an entry for a person on an enrolled device", async ({ browser }) => {
    test.skip(!hasAdminSession(), "Set E2E_ADMIN_SESSION to run the authenticated elevated execution e2e")
    const state: State = { created: [], deleted: [] }
    const { context, page } = await openPage(browser, state)
    await page.getByRole("button", { name: "New entry" }).click()
    const form = page.getByTestId("elevated-entry-form")
    await page.getByRole("combobox", { name: "Behavior", exact: true }).selectOption("approve")
    await page.getByRole("navigation", { name: "Configuration sections" }).getByRole("button", { name: "People", exact: true }).click()
    await form.getByTestId("elevated-people-users").locator("summary").click()
    await form.getByTestId("elevated-people-users").getByRole("button", { name: /Avery Operator/ }).click()
    await page.getByRole("navigation", { name: "Configuration sections" }).getByRole("button", { name: "Devices", exact: true }).click()
    await form.getByTestId("elevated-devices-enrolled").locator("summary").click()
    await form.getByTestId("elevated-devices-enrolled").getByRole("button", { name: /build-01/ }).click()
    await page.getByRole("navigation", { name: "Configuration sections" }).getByRole("button", { name: "Details", exact: true }).click()
    await page.getByText("Expiry and note", { exact: false }).click()
    await page.getByLabel("Note").fill("Release servers")
    await page.getByRole("button", { name: "Create entry" }).click()
    await expect.poll(() => state.created.length).toBe(1)
    expect(state.created[0]).toEqual({
      mode: "approve",
      people: { kind: "selected", userIds: [USER_ID], roleIds: [] },
      devices: { kind: "selected", activationIds: [DEVICE_ID], tokenIds: [], hostnames: [] },
      requireHardwareKey: false,
      expiresAt: null,
      note: "Release servers",
      enabled: true,
    })
    await context.close()
  })

  test("warns when an entry names only people and blocks a bad hostname", async ({ browser }) => {
    test.skip(!hasAdminSession(), "Set E2E_ADMIN_SESSION to run the authenticated elevated execution e2e")
    const { context, page } = await openPage(browser, { created: [], deleted: [] })
    await page.getByRole("button", { name: "New entry" }).click()
    await page.getByRole("navigation", { name: "Configuration sections" }).getByRole("button", { name: "Devices", exact: true }).click()
    await page.getByLabel("Any enrolled device").check()
    await expect(page.getByTestId("elevated-every-device-warning")).toBeVisible()
    await page.getByLabel("Selected devices").check()
    await page.getByText("Match by hostname", { exact: false }).click()
    await page.getByLabel("Hostname (reported by the device, weaker)").fill("bad host!")
    await expect(page.getByTestId("elevated-form-problems")).toContainText("is not a valid hostname")
    await expect(page.getByRole("button", { name: "Create entry" })).toBeDisabled()
    await context.close()
  })

  test("checks the effective result for a person and device", async ({ browser }) => {
    test.skip(!hasAdminSession(), "Set E2E_ADMIN_SESSION to run the authenticated elevated execution e2e")
    const { context, page } = await openPage(browser, { created: [], deleted: [] })
    await page.getByText("Check a person and device", { exact: true }).click()
    await page.getByTestId("elevated-effective-user").selectOption(USER_ID)
    await page.getByTestId("elevated-effective-device").selectOption(DEVICE_ID)
    await page.getByRole("button", { name: "Check" }).click()
    await expect(page.getByTestId("elevated-effective-result")).toContainText("Allow")
    await expect(page.getByTestId("elevated-effective-result")).toContainText("Build fleet")
    await context.close()
  })
})
