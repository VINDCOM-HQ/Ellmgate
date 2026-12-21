import { test, expect, type Browser, type Page, type Route } from "@playwright/test"
import { applyAdminSession, hasAdminSession } from "./helpers/auth"

const POLICY_ID = "e2e00000-0000-4000-8000-000000000001"

type State = {
  readonly allowPolicyOverride: boolean
  readonly saved: Array<Record<string, unknown>>
  readonly orders?: Array<Record<string, unknown>>
}

const SECOND_ID = "e2e00000-0000-4000-8000-000000000002"
const THIRD_ID = "e2e00000-0000-4000-8000-000000000003"

function orderedPolicies() {
  return [
    { ...storedPolicy(), priority: 30 },
    { ...storedPolicy(), id: SECOND_ID, name: "Contractors", priority: 20, controls: [], rules: [] },
    { ...storedPolicy(), id: THIRD_ID, name: "Everyone", priority: 10, controls: [], rules: [] },
  ]
}

function storedPolicy() {
  return {
    id: POLICY_ID,
    tenantId: "e2e00000-0000-4000-8000-0000000000ff",
    name: "Engineering guard",
    type: "tool",
    rules: [{ permission: "capability:file_delete", pattern: "*", action: "allow" }],
    controls: [{ id: "no_delete", version: 1, params: {} }],
    onBlock: "inherit",
    roleIds: [],
    userIds: [],
    priority: 0,
    enabled: true,
  }
}

async function mockApi(page: Page, state: State) {
  await page.route("**/api/v1/policies?*", (route: Route) =>
    route.fulfill({ json: { data: [storedPolicy()], nextCursor: null } }),
  )
  await page.route("**/api/v1/policies", (route: Route) =>
    route.fulfill({ json: { data: [storedPolicy()], nextCursor: null } }),
  )
  await page.route(`**/api/v1/policies/${POLICY_ID}`, async (route: Route) => {
    state.saved.push(route.request().postDataJSON() as Record<string, unknown>)
    await route.fulfill({ json: { data: storedPolicy() } })
  })
  await page.route("**/api/v1/roles*", (route: Route) => route.fulfill({ json: { data: [] } }))
  await page.route("**/api/v1/users*", (route: Route) => route.fulfill({ json: { data: [], nextCursor: null } }))
  await page.route("**/api/v1/settings/policy-block", (route: Route) =>
    route.fulfill({
      json: {
        data: {
          default: "end_turn",
          allowPolicyOverride: state.allowPolicyOverride,
          perTurnLimit: 2,
          perSessionLimit: 5,
          updatedAt: null,
        },
      },
    }),
  )
}

async function openList(browser: Browser, state: State) {
  const context = await browser.newContext()
  await applyAdminSession(context)
  const page = await context.newPage()
  await mockApi(page, state)
  for (const list of ["**/api/v1/policies", "**/api/v1/policies?*"]) {
    await page.route(list, (route: Route) => route.fulfill({ json: { data: orderedPolicies(), nextCursor: null } }))
  }
  await page.route("**/api/v1/policies/order", async (route: Route) => {
    state.orders?.push(route.request().postDataJSON() as Record<string, unknown>)
    await route.fulfill({ json: { data: { order: [], moved: [] } } })
  })
  await page.goto("/policies", { waitUntil: "domcontentloaded" })
  await expect(page.locator("[data-policy-row]").first()).toContainText("Engineering guard")
  return { context, page }
}

async function openPolicy(browser: Browser, state: State) {
  const context = await browser.newContext()
  await applyAdminSession(context)
  const page = await context.newPage()
  await mockApi(page, state)
  await page.goto("/policies", { waitUntil: "domcontentloaded" })
  await page.getByRole("cell", { name: "Engineering guard", exact: true }).click()
  await page.getByRole("button", { name: "Rules and controls", exact: true }).click()
  const panel = page.getByRole("region", { name: "Organisation controls" })
  await expect(panel).toBeVisible()
  return { context, page, panel }
}

test.describe("Policy organisation controls", () => {
  test("unauthenticated policies redirect to login", async ({ page }) => {
    await page.goto("/policies/settings")
    await expect(page).toHaveURL(/\/login/)
  })

  test("adds and removes controls, flags overridden custom rules and saves the controls", async ({ browser }) => {
    test.skip(!hasAdminSession(), "Set E2E_ADMIN_SESSION to run the authenticated policy controls e2e")
    const state: State = { allowPolicyOverride: false, saved: [] }
    const { context, page, panel } = await openPolicy(browser, state)

    await expect(page.locator("[data-control='no_delete']")).toContainText("v1")
    await expect(page.getByText("Overridden by No file deletion")).toBeVisible()
    await expect(page.getByText("When this policy blocks an action")).toHaveCount(0)

    await panel.getByRole("combobox", { name: "Add control" }).selectOption("maximum_restriction")
    await expect(page.locator("[data-control='maximum_restriction']")).toBeVisible()
    await expect(panel).toContainText("No file deletion is already covered by Maximum restriction")

    await page.locator("[data-control='maximum_restriction']").getByText("What this covers").click()
    await expect(page.locator("[data-control='maximum_restriction']")).toContainText("does not turn the OS sandbox on")

    await page.getByRole("button", { name: "Remove No file deletion" }).click()
    await expect(page.locator("[data-control='no_delete']")).toHaveCount(0)

    await expect(page.locator("[data-effective-row='file_delete']")).toContainText("Maximum restriction control")

    await page.getByRole("button", { name: "Update Policy" }).click()
    await expect.poll(() => state.saved.length).toBe(1)
    expect(state.saved[0]?.controls).toEqual([{ id: "maximum_restriction", version: 1, params: {} }])
    await context.close()
  })

  test("offers the per-policy block choice only when the deployment allows it", async ({ browser }) => {
    test.skip(!hasAdminSession(), "Set E2E_ADMIN_SESSION to run the authenticated policy controls e2e")
    const state: State = { allowPolicyOverride: true, saved: [] }
    const { context, page } = await openPolicy(browser, state)
    await expect(page.getByText("When this policy blocks an action")).toBeVisible()
    await page.getByRole("radio", { name: /Let it continue/ }).check()
    await page.getByRole("button", { name: "Update Policy" }).click()
    await expect.poll(() => state.saved.length).toBe(1)
    expect(state.saved[0]?.onBlock).toBe("continue")
    await context.close()
  })

  test("reorders by keyboard and by drag, sending the whole list in precedence order", async ({ browser }) => {
    test.skip(!hasAdminSession(), "Set E2E_ADMIN_SESSION to run the authenticated policy controls e2e")
    const state: State = { allowPolicyOverride: false, saved: [], orders: [] }
    const { context, page } = await openList(browser, state)

    const moveEveryoneUp = page.getByRole("button", { name: "Move Everyone up" })
    await moveEveryoneUp.click()
    await expect.poll(() => state.orders?.length).toBe(1)
    expect(state.orders?.[0]).toEqual({ policyIds: [POLICY_ID, THIRD_ID, SECOND_ID] })
    await expect(moveEveryoneUp).toBeEnabled()

    await page.getByRole("button", { name: /Reorder Engineering guard/ }).focus()
    await page.keyboard.press("ArrowDown")
    await expect.poll(() => state.orders?.length).toBe(2)
    expect(state.orders?.[1]).toEqual({ policyIds: [SECOND_ID, POLICY_ID, THIRD_ID] })
    await expect(moveEveryoneUp).toBeEnabled()

    await page.locator(`[data-policy-row='${THIRD_ID}']`).dragTo(page.locator(`[data-policy-row='${POLICY_ID}']`))
    await expect.poll(() => state.orders?.length).toBe(3)
    expect(state.orders?.[2]).toEqual({ policyIds: [THIRD_ID, POLICY_ID, SECOND_ID] })
    await context.close()
  })
})
