import { randomBytes, randomUUID } from "node:crypto"
import { test, expect, type Browser, type BrowserContext, type Page, type Route, type TestInfo } from "@playwright/test"
import { applyAdminSession, hasAdminSession } from "./helpers/auth"
import { CSRF_COOKIE, SESSION_COOKIE, sessionCookieFor } from "./helpers/cookie-names"
import { mintAdminSession, openDisposableDatabase, usesDisposableDatabase } from "./helpers/mcp-governance"

type Mode = "light" | "dark"

const MODES: readonly Mode[] = ["light", "dark"]

test.describe.configure({ mode: "serial" })
const SHOTS_DIR = process.env.E2E_PARITY_SHOTS_DIR?.trim()
const POLICY_ID = "e2e00000-0000-4000-8000-0000000000a9"
const MOCK_USER = "e2e00000-0000-4000-8000-0000000000a1"
const MOCK_DEVICE = "e2e00000-0000-4000-8000-0000000000d1"
const MOCK_GROUP = "e2e00000-0000-4000-8000-0000000000c1"
const MOCK_ENTRY = "e2e00000-0000-4000-8000-0000000000e1"
const MOCK_REGISTRATION = "e2e00000-0000-4000-8000-0000000000f1"

const TARGETS = {
  users: [{ id: MOCK_USER, displayName: "Avery Operator", email: "avery@e2e.test" }],
  roles: [],
  devices: [
    {
      id: MOCK_DEVICE,
      hostname: "build-01",
      platform: "linux",
      makProtection: "tpm",
      tokenId: MOCK_GROUP,
      scope: "machine",
      lastHeartbeatAt: null,
    },
  ],
  groups: [{ id: MOCK_GROUP, label: "Build servers", tokenClass: "bulk" }],
}

const ENTRY = {
  id: MOCK_ENTRY,
  mode: "approve",
  people: { kind: "selected", userIds: [MOCK_USER], roleIds: [] },
  devices: { kind: "selected", activationIds: [MOCK_DEVICE], tokenIds: [], hostnames: [] },
  requireHardwareKey: false,
  expiresAt: null,
  note: "Release servers",
  enabled: true,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  createdBy: null,
  updatedBy: null,
  appliesOnEveryDevice: false,
}

const FLEET_ROW = {
  id: MOCK_REGISTRATION,
  userId: MOCK_USER,
  enrollmentActivationId: MOCK_DEVICE,
  userEmail: "avery@e2e.test",
  userDisplayName: "Avery Operator",
  hostname: "build-01",
  machineUpn: null,
  agentVersion: "1.4.0",
  engineVersion: "1.4.0",
  configStatus: null,
  configContract: 3,
  updateStatus: "up_to_date",
  agentType: "tui",
  sessionCount: 1,
  uptimeSeconds: 3600,
  upnMismatch: false,
  lastHeartbeatAt: new Date().toISOString(),
  revokedAt: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  integrationKeyId: null,
  integrationLabel: null,
  status: "online",
  isOnline: true,
}

const UNENROLLED_ROW = {
  ...FLEET_ROW,
  id: "e2e00000-0000-4000-8000-0000000000f2",
  hostname: "laptop-unenrolled",
  enrollmentActivationId: null,
}

function baseOrigin(): string {
  const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT ?? "5000"}`
  return new URL(baseURL).origin
}

async function newContext(browser: Browser, mode: Mode, sessionId?: string): Promise<BrowserContext> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  if (sessionId) await context.addCookies([sessionCookieFor(sessionId)])
  else await applyAdminSession(context)
  await context.addCookies([{ name: "__color_mode", value: mode, url: `${baseOrigin()}/` }])
  return context
}

async function mockElevatedApi(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname === "/api/v1/elevated-execution",
    (route: Route) => route.fulfill({ json: { data: [ENTRY] } }),
  )
  await page.route("**/api/v1/elevated-execution/targets", (route: Route) => route.fulfill({ json: { data: TARGETS } }))
  await page.route("**/api/v1/elevated-execution/reports", (route: Route) =>
    route.fulfill({ json: { data: { devices: [], refusals: [] } } }),
  )
  await page.route("**/api/v1/elevated-execution/effective?*", (route: Route) =>
    route.fulfill({ json: { data: { mode: "approve", decidedBy: MOCK_ENTRY, warnings: [] } } }),
  )
}

async function mockFleet(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname === "/api/v1/agents",
    (route: Route) => route.fulfill({ json: { data: [FLEET_ROW, UNENROLLED_ROW], nextCursor: null } }),
  )
  await page.route(
    (url) => url.pathname === "/api/v1/usage",
    (route: Route) => route.fulfill({ json: { data: { rows: [], total: null, activeModelCount: 0 } } }),
  )
}

function toolPolicy() {
  return {
    id: POLICY_ID,
    tenantId: "e2e00000-0000-4000-8000-0000000000ff",
    name: "Engineering guard",
    type: "tool",
    rules: [],
    controls: [{ id: "no_delete", version: 1, params: {} }],
    onBlock: "inherit",
    roleIds: [],
    userIds: [],
    priority: 0,
    enabled: true,
  }
}

async function mockPolicies(page: Page): Promise<void> {
  await page.route("**/api/v1/policies?*", (route: Route) =>
    route.fulfill({ json: { data: [toolPolicy()], nextCursor: null } }),
  )
  await page.route("**/api/v1/policies", (route: Route) =>
    route.fulfill({ json: { data: [toolPolicy()], nextCursor: null } }),
  )
  await page.route("**/api/v1/roles*", (route: Route) => route.fulfill({ json: { data: [] } }))
  await page.route("**/api/v1/users*", (route: Route) =>
    route.fulfill({ json: { data: TARGETS.users, nextCursor: null } }),
  )
  await page.route("**/api/v1/settings/policy-block", (route: Route) =>
    route.fulfill({
      json: {
        data: { default: "end_turn", allowPolicyOverride: false, perTurnLimit: 2, perSessionLimit: 5, updatedAt: null },
      },
    }),
  )
}

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => document.documentElement.dataset.booted === "true")
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getTiming().iterations !== Number.POSITIVE_INFINITY)
        .map((animation) => animation.finished.catch(() => animation)),
    ),
  )
}

async function shoot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await settled(page)
  const path = SHOTS_DIR ? `${SHOTS_DIR}/${name}.png` : testInfo.outputPath(`${name}.png`)
  await page.screenshot({ path })
}

async function expectPreselectedEditor(page: Page, person: RegExp | null, device: RegExp): Promise<void> {
  const form = page.getByTestId("elevated-entry-form")
  await expect(form).toBeVisible()
  await expect(page.getByText("New elevated execution entry")).toBeVisible()
  await expect(form.getByRole("combobox", { name: "Behavior", exact: true })).toHaveValue("approve")
  await page.getByRole("navigation", { name: "Configuration sections" }).getByRole("button", { name: "People", exact: true }).click()
  const people = form.getByTestId("elevated-people-users")
  if (person) await expect(people.getByRole("list")).toContainText(person)
  await expect(people.getByRole("listitem")).toHaveCount(1)
  await page.getByRole("navigation", { name: "Configuration sections" }).getByRole("button", { name: "Devices", exact: true }).click()
  await expect(form.getByTestId("elevated-devices-enrolled").getByRole("list")).toContainText(device)
  await expect(form.getByTestId("elevated-devices-enrolled").getByRole("listitem")).toHaveCount(1)
  await expect(page).toHaveURL(/\/elevated-execution\/new\?/)
}

test.describe("Elevated execution shortcuts", () => {
  test.use({ actionTimeout: 15_000 })

  for (const mode of MODES) {
    test(`fleet row action opens a new entry with the device and person preselected (${mode})`, async ({
      browser,
    }, testInfo) => {
      test.skip(!hasAdminSession(), "Set E2E_ADMIN_SESSION to run the authenticated elevated execution e2e")
      const context = await newContext(browser, mode)
      const page = await context.newPage()
      await mockFleet(page)
      await mockElevatedApi(page)
      await page.goto("/agents", { waitUntil: "domcontentloaded" })
      await expect(page.getByRole("row", { name: /laptop-unenrolled/ })).toBeVisible()
      await expect(page.getByRole("button", { name: "More actions for laptop-unenrolled" })).toHaveCount(0)
      await page.getByRole("button", { name: "More actions for build-01" }).click()
      const item = page.getByRole("menuitem", { name: /Allow elevated execution…/ })
      await expect(item).toBeVisible()
      await shoot(page, testInfo, `console-fleet-row-menu-${mode}`)
      await item.click()
      await expectPreselectedEditor(page, /Avery Operator/, /build-01/)
      await shoot(page, testInfo, `console-elevated-preselected-${mode}`)
      await context.close()
    })
  }

  test("ignores a device that is not an active enrolled device", async ({ browser }) => {
    test.skip(!hasAdminSession(), "Set E2E_ADMIN_SESSION to run the authenticated elevated execution e2e")
    const context = await newContext(browser, "light")
    const page = await context.newPage()
    await mockElevatedApi(page)
    await page.goto(`/elevated-execution?device=${randomUUID()}&person=${MOCK_USER}`, { waitUntil: "domcontentloaded" })
    await expect(page.getByTestId("elevated-entry-row").first()).toContainText("Release servers")
    await expect(page.getByTestId("elevated-entry-form")).toHaveCount(0)
    await page.goto(`/elevated-execution/new?device=${randomUUID()}`, { waitUntil: "domcontentloaded" })
    await expect(page.getByRole("alert")).toHaveText(/This device is unavailable/)
    await expect(page.getByTestId("elevated-entry-form")).toHaveCount(0)
    await context.close()
  })

  for (const mode of MODES) {
    test(`the controls Effective result shows the elevated execution mode for a person and device (${mode})`, async ({
      browser,
    }, testInfo) => {
      test.skip(!hasAdminSession(), "Set E2E_ADMIN_SESSION to run the authenticated elevated execution e2e")
      const context = await newContext(browser, mode)
      const page = await context.newPage()
      await mockPolicies(page)
      await mockElevatedApi(page)
      await page.goto("/policies", { waitUntil: "domcontentloaded" })
      await page.getByRole("cell", { name: "Engineering guard", exact: true }).click()
      await page.getByRole("navigation", { name: "Configuration sections" }).getByRole("button", { name: "Rules and controls", exact: true }).click()
      const row = page.locator("[data-effective-row='elevated_execution']")
      await expect(row).toContainText("Choose a person and a device")
      await page.getByLabel("Effective result person").selectOption(MOCK_USER)
      await page.getByLabel("Effective result device").selectOption(MOCK_DEVICE)
      await expect(row.getByTestId("elevated-effective-mode")).toHaveText("Allow with approval")
      await expect(row).toContainText('Elevated execution entry "Release servers"')
      await row.scrollIntoViewIfNeeded()
      await shoot(page, testInfo, `console-effective-elevated-${mode}`)
      await context.close()
    })
  }
})

type Seeded = { readonly registrationId: string; readonly activationId: string; readonly ownerId: string }

const VIEWER_PASSWORD = randomBytes(18).toString("base64url")
const VIEWER_NEW_PASSWORD = randomBytes(18).toString("base64url")
const VIEWER_EMAIL = `e2e-viewer-${randomBytes(4).toString("hex")}@e2e.test`
const DEVICE_HOSTNAME = `e2e-elevated-${randomBytes(4).toString("hex")}`

async function seedEnrolledRegistration(): Promise<Seeded> {
  const sql = openDisposableDatabase()
  try {
    const email = process.env.E2E_ADMIN_EMAIL?.trim().toLowerCase() ?? ""
    const [owner] = await sql<{ id: string; tenant_id: string }[]>`
      SELECT id, tenant_id FROM "user" WHERE lower(email) = ${email} LIMIT 1`
    if (!owner) throw new Error("the e2e owner was not found in the scratch database")
    const tokenId = randomUUID()
    const activationId = randomUUID()
    const registrationId = randomUUID()
    const key = randomBytes(32).toString("base64url")
    await sql`INSERT INTO enrollment_token (id, tenant_id, token_class, enrollment_key_enc, label, max_activations, hourly_cap, expires_at, mak_requirement, created_by)
      VALUES (${tokenId}, ${owner.tenant_id}, 'bulk', 'e2e', 'E2E servers', 10, 10, now() + interval '30 days', 'optional', ${owner.id})`
    await sql`INSERT INTO enrollment_activation (id, tenant_id, token_id, status, device_key_pub, device_key_thumbprint, hostname, platform, scope)
      VALUES (${activationId}, ${owner.tenant_id}, ${tokenId}, 'active', ${key}, ${key}, ${DEVICE_HOSTNAME}, 'linux', 'machine')`
    await sql`INSERT INTO agent_registration (id, tenant_id, user_id, hostname, agent_version, agent_type, enrollment_activation_id, last_heartbeat_at)
      VALUES (${registrationId}, ${owner.tenant_id}, ${owner.id}, ${DEVICE_HOSTNAME}, '1.4.0', 'tui', ${activationId}, now())`
    return { registrationId, activationId, ownerId: owner.id }
  } finally {
    await sql.end()
  }
}

async function mintViewerSession(page: Page): Promise<string> {
  const admin = await mintAdminSession(page.request)
  const headers = { ...admin.headers, origin: baseOrigin() }
  const created = await page.request.post("/api/v1/users", {
    headers,
    data: { email: VIEWER_EMAIL, password: VIEWER_PASSWORD },
  })
  expect(created.ok(), `creating the viewer answered ${created.status()} ${await created.text()}`).toBe(true)
  const viewerId = ((await created.json()) as { data: { id: string } }).data.id
  const role = await page.request.post("/api/v1/roles", {
    headers,
    data: {
      name: `E2E configuration viewer ${randomBytes(3).toString("hex")}`,
      permissions: { console_access: true, view_configuration: true, view_fleet: true },
      applicability: "explicit_subjects",
      assignedUserIds: [viewerId],
    },
  })
  expect(role.ok(), `creating the viewer role answered ${role.status()} ${await role.text()}`).toBe(true)
  const first = await signInViewer(page, VIEWER_PASSWORD)
  const changed = await page.request.put("/api/v1/me/password", {
    headers: {
      origin: baseOrigin(),
      cookie: `${SESSION_COOKIE}=${first.sessionId}; ${CSRF_COOKIE}=${first.csrfToken}`,
      "x-csrf-token": first.csrfToken,
      "content-type": "application/json",
    },
    data: { newPassword: VIEWER_NEW_PASSWORD },
  })
  expect(changed.ok(), `changing the viewer password answered ${changed.status()} ${await changed.text()}`).toBe(true)
  return (await signInViewer(page, VIEWER_NEW_PASSWORD)).sessionId
}

function cookieValue(setCookies: readonly string[], name: string): string | undefined {
  const cookie = setCookies.find((value) => value.startsWith(`${name}=`))
  const raw = cookie?.split(";")[0]?.slice(name.length + 1)
  return raw === undefined ? undefined : decodeURIComponent(raw)
}

async function signInViewer(page: Page, password: string): Promise<{ sessionId: string; csrfToken: string }> {
  const signIn = await page.request.post("/api/v1/browser-sessions", {
    headers: { origin: baseOrigin() },
    data: { grant: "password", email: VIEWER_EMAIL, password },
  })
  expect(signIn.ok(), `viewer sign-in answered ${signIn.status()} ${await signIn.text()}`).toBe(true)
  const setCookies = signIn
    .headersArray()
    .filter((header) => header.name.toLowerCase() === "set-cookie")
    .map((header) => header.value)
  const sessionId = cookieValue(setCookies, SESSION_COOKIE)
  const csrfToken = cookieValue(setCookies, CSRF_COOKIE)
  if (!sessionId || !csrfToken) throw new Error("viewer sign-in set no session or CSRF cookie")
  return { sessionId, csrfToken }
}

test.describe("Elevated execution shortcut on the agent detail page", () => {
  test.use({ actionTimeout: 15_000 })

  let seeded: Seeded | null = null

  test.beforeAll(async () => {
    if (!hasAdminSession() || !usesDisposableDatabase()) return
    seeded = await seedEnrolledRegistration()
  })

  for (const mode of MODES) {
    test(`offers Allow elevated execution… to Manage security and preselects the device (${mode})`, async ({
      browser,
    }, testInfo) => {
      test.skip(seeded === null, "Needs E2E_ADMIN_SESSION and a scratch database (DATABASE_URL name containing test)")
      const { registrationId } = seeded ?? { registrationId: "" }
      const context = await newContext(browser, mode)
      const page = await context.newPage()
      await page.goto(`/agents/${registrationId}`, { waitUntil: "domcontentloaded" })
      const shortcut = page.getByTestId("agent-elevated-shortcut")
      await expect(shortcut).toHaveText(/Allow elevated execution…/)
      await shoot(page, testInfo, `console-agent-detail-shortcut-${mode}`)
      await shortcut.click()
      await expectPreselectedEditor(page, null, new RegExp(DEVICE_HOSTNAME))
      await context.close()
    })
  }

  test("is hidden from a person without Manage security, who also cannot open a preselected entry", async ({
    browser,
  }) => {
    test.skip(seeded === null, "Needs E2E_ADMIN_SESSION and a scratch database")
    const { registrationId, activationId, ownerId } = seeded ?? { registrationId: "", activationId: "", ownerId: "" }
    const admin = await browser.newContext()
    const viewerSession = await mintViewerSession(await admin.newPage()).finally(() => admin.close())
    const context = await newContext(browser, "light", viewerSession)
    const page = await context.newPage()
    await page.goto(`/agents/${registrationId}`, { waitUntil: "domcontentloaded" })
    await expect(page.getByRole("heading", { name: DEVICE_HOSTNAME })).toBeVisible()
    await expect(page.getByTestId("agent-elevated-shortcut")).toHaveCount(0)
    await mockFleet(page)
    await page.goto("/agents", { waitUntil: "domcontentloaded" })
    await expect(page.getByRole("row", { name: /build-01/ })).toBeVisible()
    await expect(page.getByRole("button", { name: "More actions for build-01" })).toHaveCount(0)
    await page.goto(`/elevated-execution?device=${activationId}&person=${ownerId}`, { waitUntil: "domcontentloaded" })
    await expect(
      page.getByText("Read only. Changing elevated execution needs the Manage security permission."),
    ).toBeVisible()
    await expect(page.getByTestId("elevated-entry-form")).toHaveCount(0)
    await context.close()
  })
})
