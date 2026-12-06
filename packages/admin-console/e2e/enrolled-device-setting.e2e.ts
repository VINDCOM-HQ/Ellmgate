import { test, expect, type Page, type Route } from "@playwright/test"
import { errorEnvelope } from "@vindcom/platform-core/http/error-body"
import { applyAdminSession, hasAdminSession } from "./helpers/auth"

const COUNTS = { attestedFresh: 4, attestedStale: 1, asserted: 2, userEnrollment: 3, proofLess: 5 }
const DEVICE_SESSIONS = { attestedFresh: 5, attestedStale: 1, asserted: 4, userEnrollment: 3, proofLess: 6 }
const REFUSED_USERS = 9
const EXEMPT = ["ellmgate-console", "ellmgate-console-chat", "ellmgate-webui"].map((clientId) => ({
  issuer: "local",
  clientId,
}))
const NOBODY = { noProof: 0, asserted: 0, attestationStale: 0, noMak: 0, machineProof: 0 }

type Mode = "off" | "report" | "enforce"
type Poller = { replica: string; lastPollAt: string; deviceEnforcement: boolean; reportMode: boolean }
type Gateway = {
  state: "confirmed" | "stale" | "never" | "unknown"
  lastPollAt: string | null
  pollers: Poller[] | null
}
type WouldRefuse = { windowDays: number; users: number; reasons: typeof NOBODY }
type EnterpriseWebui = "not_configured" | "exempt" | "missing"
type State = {
  mode: Mode
  gateway: Gateway
  refuse?: string
  enterpriseWebui?: EnterpriseWebui
  wouldRefuse?: WouldRefuse
  patches: Array<Record<string, unknown>>
}

const poller = (replica: string, deviceEnforcement: boolean, reportMode: boolean): Poller => ({
  replica,
  lastPollAt: new Date().toISOString(),
  deviceEnforcement,
  reportMode,
})
const P3_POLLER = () => poller("0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c2d", true, false)
const P44_POLLER = () => poller("1b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c2d", true, true)
const LEGACY_POLLER = () => poller("legacy:abc", false, false)
const ready = (pollers: Poller[]): Gateway => ({ state: "confirmed", lastPollAt: new Date().toISOString(), pollers })

function settings(state: State) {
  return {
    requireEnrolledDeviceMode: state.mode,
    exemptBrowserClients: EXEMPT,
    enterpriseWebui: state.enterpriseWebui ?? "not_configured",
    userKeyCapDefault: 25,
    userKeyDormantDays: 90,
    attestationMaxAgeHours: 24,
  }
}

async function mockApi(page: Page, state: State) {
  await page.route("**/api/v1/enrolled-device-readiness", (route: Route) =>
    route.fulfill({
      json: {
        data: {
          windowDays: 7,
          counts: COUNTS,
          refusedUsers: REFUSED_USERS,
          deviceSessions: DEVICE_SESSIONS,
          wouldRefuse: state.wouldRefuse ?? { windowDays: 7, users: 0, reasons: NOBODY },
          gateway: state.gateway,
        },
      },
    }),
  )
  await page.route("**/api/v1/user-key-settings", async (route: Route) => {
    if (route.request().method() === "PATCH") {
      const body = route.request().postDataJSON() as { requireEnrolledDeviceMode?: Mode }
      state.patches.push(body)
      if (state.refuse) return route.fulfill({ status: 403, json: errorEnvelope({ status: 403, code: state.refuse }) })
      state.mode = body.requireEnrolledDeviceMode ?? state.mode
    }
    return route.fulfill({ json: { data: settings(state) } })
  })
}

async function openCard(browser: import("@playwright/test").Browser, state: State) {
  const context = await browser.newContext()
  await applyAdminSession(context)
  const page = await context.newPage()
  await mockApi(page, state)
  await page.goto("/settings#enrolled-devices", { waitUntil: "domcontentloaded" })
  const card = page.getByTestId("enrolled-device-card")
  await expect(card).toBeVisible()
  return { context, page, card }
}

test.describe("Require enrolled device setting", () => {
  test("unauthenticated settings redirect to login", async ({ page }) => {
    await page.goto("/settings#enrolled-devices")
    await expect(page).toHaveURL(/\/login/)
  })

  test("report and enforce stay unavailable until every gateway supports them, then enforce asks for the readiness confirmation", async ({
    browser,
  }) => {
    test.skip(!hasAdminSession(), "Set E2E_ADMIN_SESSION to run the authenticated enrolled device e2e")
    const state: State = { mode: "off", gateway: { state: "never", lastPollAt: null, pollers: [] }, patches: [] }
    const { context, page, card } = await openCard(browser, state)

    await expect(card.getByTestId("mode-status")).toHaveText("Off")
    await expect(card.getByTestId("gateway-state")).toHaveText("No gateway has checked in")
    await expect(card.getByRole("radio", { name: "Off" })).toBeChecked()
    await expect(card.getByRole("radio", { name: "Report only" })).toBeDisabled()
    await expect(card.getByRole("radio", { name: "Enforce" })).toBeDisabled()
    await expect(card.getByTestId("mode-unavailable")).toBeVisible()
    await expect(card.getByTestId("exempt-clients")).toContainText("ellmgate-webui")
    await expect(card).toContainText("6 of 15 would be admitted")
    await expect(card.getByTestId("adoption-link")).toHaveAttribute("href", "/device-enrollment#adoption")

    state.gateway = ready([P3_POLLER(), LEGACY_POLLER()])
    await page.reload({ waitUntil: "domcontentloaded" })
    await expect(card.getByTestId("gateway-pollers")).toContainText("Needs an update")
    await expect(card.getByRole("radio", { name: "Enforce" })).toBeDisabled()

    state.gateway = ready([P3_POLLER()])
    await page.reload({ waitUntil: "domcontentloaded" })
    await expect(card.getByTestId("gateway-pollers")).toContainText("Update for report mode")
    await expect(card.getByRole("radio", { name: "Report only" })).toBeDisabled()
    await expect(card.getByRole("radio", { name: "Enforce" })).toBeEnabled()

    state.gateway = ready([P44_POLLER()])
    await page.reload({ waitUntil: "domcontentloaded" })
    await expect(card.getByTestId("gateway-state")).toHaveText("Gateway ready")
    await expect(card.getByRole("radio", { name: "Report only" })).toBeEnabled()
    await card.getByRole("radio", { name: "Enforce" }).click()
    await expect(page.getByRole("dialog")).toContainText(
      "9 of 15 recently active users would be refused on at least one device",
    )
    await page.getByRole("dialog").getByRole("button", { name: "Enforce" }).click()
    await expect(card.getByTestId("mode-status")).toHaveText("Enforced")
    await expect(card.getByRole("radio", { name: "Enforce" })).toBeChecked()
    expect(state.patches).toEqual([{ requireEnrolledDeviceMode: "enforce" }])
    await context.close()
  })

  test("selecting report only needs no confirmation and shows who would have been refused", async ({ browser }) => {
    test.skip(!hasAdminSession(), "Set E2E_ADMIN_SESSION to run the authenticated enrolled device e2e")
    const state: State = {
      mode: "off",
      gateway: ready([P44_POLLER()]),
      wouldRefuse: { windowDays: 7, users: 3, reasons: { ...NOBODY, noProof: 1, asserted: 2 } },
      patches: [],
    }
    const { context, page, card } = await openCard(browser, state)
    await expect(card.getByTestId("would-refuse")).toHaveCount(0)
    await card.getByRole("radio", { name: "Report only" }).click()
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await expect(card.getByTestId("mode-status")).toHaveText("Report only")
    const panel = card.getByTestId("would-refuse")
    await expect(panel).toContainText("3 users would have been refused at the console in the last 7 days.")
    await expect(panel).toContainText("Asserted, not attested")
    await expect(panel).toContainText('mode="report"')
    expect(state.patches).toEqual([{ requireEnrolledDeviceMode: "report" }])
    await context.close()
  })

  test("moving from enforce to report asks for the owner's step-up and shows a refusal", async ({ browser }) => {
    test.skip(!hasAdminSession(), "Set E2E_ADMIN_SESSION to run the authenticated enrolled device e2e")
    const state: State = { mode: "enforce", gateway: ready([P44_POLLER()]), refuse: "owner_required", patches: [] }
    const { context, page, card } = await openCard(browser, state)
    await card.getByRole("radio", { name: "Report only" }).click()
    const dialog = page.getByRole("dialog")
    await expect(dialog).toContainText("Report instead of enforcing")
    await dialog.getByLabel("Owner password (local accounts)").fill("not-the-password")
    await dialog.getByRole("button", { name: "Switch to report only" }).click()
    await expect(dialog.getByRole("alert")).toHaveText("Only the owner can relax this requirement.")
    await expect(card.getByTestId("mode-status")).toHaveText("Enforced")
    expect(state.patches).toEqual([{ requireEnrolledDeviceMode: "report", password: "not-the-password" }])
    await context.close()
  })

  test("turning it off from report asks for the owner's step-up", async ({ browser }) => {
    test.skip(!hasAdminSession(), "Set E2E_ADMIN_SESSION to run the authenticated enrolled device e2e")
    const state: State = { mode: "report", gateway: ready([P44_POLLER()]), patches: [] }
    const { context, page, card } = await openCard(browser, state)
    await card.getByRole("radio", { name: "Off" }).click()
    const dialog = page.getByRole("dialog")
    await expect(dialog).toContainText("Stop requiring an enrolled device")
    await dialog.getByLabel("Owner password (local accounts)").fill("owner-password")
    await dialog.getByRole("button", { name: "Turn off" }).click()
    await expect(card.getByTestId("mode-status")).toHaveText("Off")
    expect(state.patches).toEqual([{ requireEnrolledDeviceMode: "off", password: "owner-password" }])
    await context.close()
  })

  test("warns that an Enterprise SSO WebUI without its own client id will be refused", async ({ browser }) => {
    test.skip(!hasAdminSession(), "Set E2E_ADMIN_SESSION to run the authenticated enrolled device e2e")
    const { context, page } = await openCard(browser, {
      mode: "off",
      gateway: { state: "never", lastPollAt: null, pollers: [] },
      enterpriseWebui: "missing",
      patches: [],
    })
    await expect(page.getByTestId("webui-warning")).toContainText("the WebUI will be refused while this is on")
    await context.close()
  })
})
