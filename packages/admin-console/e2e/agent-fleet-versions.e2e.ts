import { test, expect, type Browser, type Page } from "@playwright/test"
import { applyAdminSession, hasAdminSession } from "./helpers/auth"
import { openDisposableDatabase, usesDisposableDatabase } from "./helpers/mcp-governance"

type Mode = "light" | "dark"

const WIDTHS = [1440, 1024] as const
const NOW = Date.now()
const minutesAgo = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString()

const agent = (fields: Record<string, unknown>) => ({
  userId: "b2000000-0000-4000-8000-000000000002",
  userEmail: "ada@corp.example",
  userDisplayName: "Ada Lovelace",
  machineUpn: null,
  agentVersion: "1.1.0",
  engineVersion: "1.1.0",
  configStatus: null,
  configContract: 2,
  sessionCount: 1,
  uptimeSeconds: 3600,
  upnMismatch: false,
  lastHeartbeatAt: minutesAgo(1),
  revokedAt: null,
  createdAt: minutesAgo(600),
  integrationKeyId: null,
  integrationLabel: null,
  status: "online",
  isOnline: true,
  ...fields,
})

const AGENTS = [
  agent({ id: "a5000000-0000-4000-8000-000000000001", hostname: "WS-FINANCE-01", agentType: "desktop", agentVersion: "1.0.2", engineVersion: "1.0.2", configStatus: "engine_update_required", updateStatus: "update_required", machineUpn: "ada@corp.example" }),
  agent({ id: "a5000000-0000-4000-8000-000000000002", hostname: "WS-LAB-07", agentType: "tui", agentVersion: "1.2.0", engineVersion: "1.2.0", updateStatus: "console_update_required", sessionCount: 3, uptimeSeconds: 93_600 }),
  agent({ id: "a5000000-0000-4000-8000-000000000003", hostname: "WS-DESIGN-03", agentType: "vscode", agentVersion: "1.0.9", engineVersion: "1.0.8", updateStatus: "update_available", userDisplayName: "Grace Hopper", userEmail: "grace@corp.example", machineUpn: "svc-design@corp.example", upnMismatch: true }),
  agent({ id: "a5000000-0000-4000-8000-000000000004", hostname: "WS-OPS-11", agentType: "tui", updateStatus: "up_to_date" }),
  agent({ id: "a5000000-0000-4000-8000-000000000006", hostname: "KIOSK-RECEPTION-04", agentType: "desktop", updateStatus: "up_to_date", lastHeartbeatAt: minutesAgo(5), status: "stale", isOnline: false, revokedAt: minutesAgo(90), userDisplayName: "Front Desk", userEmail: "frontdesk@corp.example" }),
  agent({ id: "a5000000-0000-4000-8000-000000000005", hostname: "WS-LEGACY-02", agentType: "desktop", agentVersion: "legacy", engineVersion: null, configContract: null, updateStatus: "unknown", lastHeartbeatAt: minutesAgo(30), status: "offline", isOnline: false }),
  agent({ id: "a5000000-0000-4000-8000-000000000007", hostname: "ci-runner-pool", agentType: "integration", integrationLabel: "Build pipeline", integrationKeyId: "c1000000-0000-4000-8000-000000000001", updateStatus: null, userDisplayName: "Build Bot", userEmail: "build-bot@corp.example", sessionCount: 0 }),
]

const COMPATIBILITY = {
  adminConsole: { version: "1.1.0", comparable: true, consoleContract: 1, engineContract: 2 },
  gateways: [
    { instanceId: "gateway-eu-1", version: "1.1.0", status: "up_to_date", lastSeenAt: minutesAgo(3) },
    { instanceId: "gateway-us-2", version: "1.0.4", status: "update_available", lastSeenAt: minutesAgo(4) },
  ],
  clients: { update_required: 1, console_update_required: 1, update_available: 1, up_to_date: 2, unknown: 1, total: 6 },
  signals: [
    {
      source: "audit_batch",
      reason: "audit_content_unknown",
      agentType: "tui",
      clientVersion: "1.2.0",
      seenCount: 4,
      lastSeenAt: minutesAgo(12),
    },
  ],
}

async function mockFleet(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname === "/api/v1/agents",
    (route) => route.fulfill({ json: { data: AGENTS, nextCursor: null } }),
  )
  await page.route(
    (url) => url.pathname === "/api/v1/fleet-compatibility",
    (route) => route.fulfill({ json: { data: COMPATIBILITY } }),
  )
  await page.route(
    (url) => url.pathname === "/api/v1/usage",
    (route) => route.fulfill({ json: { data: { rows: [], total: null, activeModelCount: 0 } } }),
  )
}

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => document.documentElement.dataset.booted === "true")
  await expect(page.locator("#app-boot")).toBeHidden()
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getTiming().iterations !== Number.POSITIVE_INFINITY)
        .map((animation) => animation.finished),
    ),
  )
}

async function openWithMode(
  browser: Browser,
  mode: Mode,
  width: number = WIDTHS[0],
): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({ viewport: { width, height: 1800 } })
  await applyAdminSession(context)
  const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT ?? "5000"}`
  await context.addCookies([{ name: "__color_mode", value: mode, url: `${new URL(baseURL).origin}/` }])
  const page = await context.newPage()
  return { page, close: () => context.close() }
}

test.describe("Agent fleet versions", () => {
  test.use({ actionTimeout: 15_000 })

  test.beforeAll(() => {
    expect(hasAdminSession(), "global setup must mint an admin session so no spec is skipped").toBe(true)
  })

  for (const mode of ["light", "dark"] as const) {
    test(`flags outdated and newer clients and gateways (${mode})`, async ({ browser }, testInfo) => {
      test.setTimeout(180_000)
      for (const width of WIDTHS) {
        const { page, close } = await openWithMode(browser, mode, width)
        try {
          await mockFleet(page)
          await page.goto("/agents", { waitUntil: "domcontentloaded" })
          const versions = page.getByTestId("deployment-summary")
          await expect(versions.getByTestId("console-version")).toContainText("1.1.0")
          await expect(versions.getByTestId("gateway-version").filter({ hasText: "gateway-us-2" })).toContainText("Update available")
          await expect(versions.getByTestId("console-update-signals")).toContainText("1.2.0")
          const updates = page.getByTestId("client-updates")
          await expect(updates.getByTestId("client-updates-update_required")).toHaveText("1")
          await expect(updates.getByTestId("client-updates-console_update_required")).toHaveText("1")
          await expect(page.getByTestId("fleet-overview").getByTestId("connection-online")).toHaveText("5")
          await expect(page.getByTestId("fleet-update-notice")).toContainText("Console update required")
          await expect(page.getByRole("row", { name: /WS-FINANCE-01/ })).toContainText("Update required")
          await expect(page.getByRole("row", { name: /WS-DESIGN-03/ })).toContainText("Update available")
          await expect(page.getByRole("row", { name: /ci-runner-pool/ })).toContainText("Not rated")
          await settled(page)
          await page.screenshot({ path: testInfo.outputPath(`agents-${mode}-${width}.png`), fullPage: true })
          if (width !== WIDTHS[0]) continue

          await updates.getByRole("button", { name: /^Update required\s*1$/ }).click()
          await expect(page.getByRole("row", { name: /WS-FINANCE-01/ })).toBeVisible()
          await expect(page.getByRole("row", { name: /WS-OPS-11/ })).toHaveCount(0)
          await expect(page.getByRole("button", { name: "Remove filter Update: Update required" })).toBeVisible()
          await page.getByTestId("deployment-summary").getByText("Reports this console does not recognise").click()
          await settled(page)
          await page.screenshot({ path: testInfo.outputPath(`agents-filtered-${mode}.png`) })
          await page.getByRole("button", { name: "Remove filter Update: Update required" }).click()
          await expect(page.getByRole("row", { name: /WS-OPS-11/ })).toBeVisible()

          await page.getByTestId("fleet-update-notice").getByRole("button", { name: /client is newer than this console/ }).click()
          await expect(page.getByRole("row", { name: /WS-LAB-07/ })).toBeVisible()
          await expect(page.getByRole("row", { name: /WS-FINANCE-01/ })).toHaveCount(0)
          await page.getByRole("button", { name: "Clear all" }).click()

          await page.getByRole("button", { name: "More fleet actions" }).focus()
          await page.keyboard.press("ArrowDown")
          await expect(page.getByRole("menuitem", { name: /Clean up offline registrations \(1\)/ })).toBeFocused()
          await settled(page)
          await page.screenshot({ path: testInfo.outputPath(`agents-menu-${mode}.png`), clip: { x: 900, y: 90, width: 540, height: 260 } })
          await page.keyboard.press("Escape")
          await expect(page.getByRole("menu")).toHaveCount(0)
          await expect(page.getByRole("button", { name: "More fleet actions" })).toBeFocused()

          await page.getByRole("button", { name: "Hide this notice for this browser session" }).click()
          await expect(page.getByTestId("fleet-update-notice")).toHaveCount(0)
          await page.reload({ waitUntil: "domcontentloaded" })
          await expect(page.getByRole("row", { name: /WS-OPS-11/ })).toBeVisible()
          await expect(page.getByTestId("fleet-update-notice")).toHaveCount(0)

          await page.goto("/agents?update=console_update_required", { waitUntil: "domcontentloaded" })
          await expect(page.getByRole("row", { name: /WS-LAB-07/ })).toBeVisible()
          await expect(page.getByRole("row", { name: /WS-OPS-11/ })).toHaveCount(0)        } finally {
          await close()
        }
      }
    })
  }

  test("shows the device detail for an outdated client in light and dark", async ({ browser }, testInfo) => {
    test.setTimeout(180_000)
    test.skip(!usesDisposableDatabase(), "the detail page reads a seeded registration from a disposable database")
    const sql = openDisposableDatabase()
    const email = process.env.E2E_ADMIN_EMAIL ?? ""
    const [owner] = await sql<{ id: string; tenant_id: string }[]>`
      SELECT id, tenant_id FROM "user" WHERE email = ${email} LIMIT 1
    `
    expect(owner, "the e2e owner exists").toBeDefined()
    const [seeded] = await sql<{ id: string }[]>`
      INSERT INTO agent_registration (tenant_id, user_id, hostname, machine_upn, agent_version, engine_version, agent_type, config_status, config_contract, session_count, uptime_seconds, last_heartbeat_at)
      VALUES (${owner?.tenant_id ?? null}, ${owner?.id ?? null}, 'WS-FINANCE-01', 'ws-finance-01@corp.example', '1.0.2', '1.0.2', 'desktop', 'engine_update_required', 1, 2, 7260, now())
      RETURNING id
    `
    try {
      for (const mode of ["light", "dark"] as const) {
        for (const width of WIDTHS) {
          const { page, close } = await openWithMode(browser, mode, width)
          try {
            await page.goto(`/agents/${seeded?.id}`, { waitUntil: "domcontentloaded" })
            await expect(page.getByTestId("agent-update-required")).toContainText("Update Ellmgate on this device")
            await expect(page.getByTestId("agent-update-status")).toContainText("Update required")
            await expect(page.getByTestId("agent-status-chips")).toContainText("Online")
            await expect(page.getByRole("heading", { level: 2, name: "Policy and configuration" })).toBeVisible()
            await settled(page)
            await page.screenshot({ path: testInfo.outputPath(`agent-detail-${mode}-${width}.png`), fullPage: true })
          } finally {
            await close()
          }
        }
      }
    } finally {
      await sql`DELETE FROM agent_registration WHERE id = ${seeded?.id ?? null}`
      await sql.end()
    }
  })
})
