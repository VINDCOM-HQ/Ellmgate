import { afterAll, describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"

registerSvelteSsr()

const appPage: { data: Record<string, unknown>; url: URL; params: Record<string, string>; state: Record<string, unknown> } = {
  data: {},
  url: new URL("http://localhost/usage"),
  params: {},
  state: {},
}

mock.module("$app/state", () => ({ page: appPage }))
mock.module("$app/navigation", () => ({ goto: async () => {}, beforeNavigate: () => {}, replaceState: () => {}, refreshAll: async () => {} }))
mock.module("#lib/stores/toast.svelte.ts", () => ({ addToast: () => {} }))
mock.module("#lib/stores/breadcrumb-label.svelte.ts", () => ({ setBreadcrumbLabel: () => {}, clearBreadcrumbLabel: () => {}, breadcrumbLabelFor: () => null }))

const { default: TokenLimitsTab } = await import("#lib/components/usage/TokenLimitsTab.svelte")
const { default: GatewayBudgetsTab } = await import("#lib/components/usage/GatewayBudgetsTab.svelte")
const { default: TokenLimitConfiguration } = await import("./token-limits/TokenLimitConfiguration.svelte")
const { default: GatewayBudgetConfiguration } = await import("./gateway-budgets/GatewayBudgetConfiguration.svelte")

const LIMIT_ID = "c0000000-0000-4000-8000-000000000001"
const BUDGET_ID = "c0000000-0000-4000-8000-000000000002"
const KEY_ID = "d0000000-0000-4000-8000-000000000004"
const READ_ONLY = "Read only. Changing limits and budgets needs the Manage usage limits permission."

const limit = {
  id: LIMIT_ID,
  name: "Monthly global cap",
  target: "role",
  roleId: "r1",
  departmentId: null,
  period: "monthly",
  limitType: "both",
  maxTokens: 1_000_000,
  maxCostMicroCents: 5_000_000_000,
  startsAt: "2026-01-01T00:00:00.000Z",
  endsAt: null,
  enabled: true,
}

const budget = {
  id: BUDGET_ID,
  scopeType: "integration_key",
  integrationAccessKeyId: KEY_ID,
  userId: null,
  roleId: null,
  departmentId: null,
  softLimitReachedAt: null,
  periodType: "daily",
  requestLimit: 100,
  tokenLimit: null,
  estimatedCostLimitMicroCents: null,
  provider: "openai",
  model: null,
  hardLimitEnabled: true,
  enabled: true,
  usage: { periodStart: "2026-12-13T00:00:00.000Z", requests: 100, tokens: 0, costMicroCents: 0 },
}

const names = { users: new Map(), roles: new Map([["r1", "Engineers"]]), departments: new Map(), keys: new Map([[KEY_ID, "Nightly job"]]) }

describe("token limits list", () => {
  it("links each limit and Add limit to nested pages instead of opening a sheet", () => {
    const html = render(TokenLimitsTab, { props: { canManage: true, limits: [limit], names } }).body
    expect(html).toContain(`href="/usage/token-limits/${LIMIT_ID}"`)
    expect(html).toContain('href="/usage/token-limits/new"')
    for (const value of ["Monthly global cap", "Role: Engineers", "Tokens and cost", "1.0M tokens · $50.00", "Active"]) expect(html).toContain(value)
    expect(html).not.toContain('role="dialog"')
    expect(html).not.toContain(READ_ONLY)
  })

  it("leaves out Add limit for a reader and says why", () => {
    const html = render(TokenLimitsTab, { props: { canManage: false, limits: [limit], names } }).body
    expect(html).not.toContain('href="/usage/token-limits/new"')
    expect(html).toContain(READ_ONLY)
    expect(html).toContain(`href="/usage/token-limits/${LIMIT_ID}"`)
  })
})

describe("gateway budgets list", () => {
  it("shows each budget's usage against its limit and links to its page", () => {
    const html = render(GatewayBudgetsTab, { props: { canManage: true, policies: [budget], names, loading: false } }).body
    expect(html).toContain(`href="/usage/gateway-budgets/${BUDGET_ID}"`)
    expect(html).toContain('href="/usage/gateway-budgets/new"')
    expect(html).toContain('role="meter"')
    expect(html).toContain('aria-valuenow="100"')
    for (const value of ["Integration key: Nightly job", "openai / any model", "Limit reached", "Hard"]) expect(html).toContain(value)
    expect(html).toContain("https://docs.ellmgate.ai/admin-console/usage-and-limits/#gateway-budgets")
    expect(html).not.toContain("not available in this edition")
  })

  it("narrows to the integration key it was opened for and carries it to Add budget", () => {
    const other = { ...budget, id: "c0000000-0000-4000-8000-000000000003", scopeType: "tenant", integrationAccessKeyId: null }
    const html = render(GatewayBudgetsTab, { props: { canManage: true, policies: [budget, other], names, loading: false, integrationKeyId: KEY_ID } }).body
    expect(html).toContain(`href="/usage/gateway-budgets/new?integrationKeyId=${KEY_ID}"`)
    expect(html).toContain("Key: Nightly job")
    expect(html).not.toContain(`href="/usage/gateway-budgets/${other.id}"`)
  })

  it("is read only without manage_usage", () => {
    const html = render(GatewayBudgetsTab, { props: { canManage: false, policies: [], names, loading: false } }).body
    expect(html).not.toContain('href="/usage/gateway-budgets/new"')
    expect(html).toContain(READ_ONLY)
    expect(html).toContain("No gateway budgets yet")
  })
})

describe("limit and budget editor pages", () => {
  it("open as full pages with a way back to their tab", () => {
    appPage.data = { permissionFlags: { manage_usage: true } }
    appPage.url = new URL("http://localhost/usage/token-limits/new")
    const limitPage = render(TokenLimitConfiguration).body
    expect(limitPage).toContain("Add token limit")
    expect(limitPage).toContain('href="/usage?tab=limits"')
    expect(limitPage).not.toContain('role="dialog"')
    appPage.url = new URL(`http://localhost/usage/gateway-budgets/${BUDGET_ID}`)
    const budgetPage = render(GatewayBudgetConfiguration, { props: { policyId: BUDGET_ID } }).body
    expect(budgetPage).toContain('href="/usage?tab=gateway-budgets"')
    expect(budgetPage).toContain("Loading budget")
  })

  it("tell a reader the page is read only", () => {
    appPage.data = { permissionFlags: { view_all_usage: true } }
    appPage.url = new URL(`http://localhost/usage/token-limits/${LIMIT_ID}`)
    expect(render(TokenLimitConfiguration, { props: { limitId: LIMIT_ID } }).body).toContain(READ_ONLY)
  })
})

afterAll(() => mock.restore())
