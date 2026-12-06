import { beforeEach, describe, expect, it, mock } from "bun:test"
import { isHttpError } from "@sveltejs/kit"
import { render } from "svelte/server"
import { featureAccessMessage } from "@vindcom/platform-core/schemas/license-access"
import { ApiError } from "#lib/server/api-utils.ts"
import { ENTERPRISE_EDITION_MESSAGE } from "#lib/enterprise-ui/edition-copy.ts"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"

registerSvelteSsr()

const TENANT = "55550000-0000-4000-8000-000000000005"

const ACCOUNT_SHELLS = [
  { route: "connections", key: "connections", label: "Connected accounts" },
  { route: "discord-callback", key: "discord-callback", label: "Discord connection" },
] as const

const state = {
  requestedViews: [] as string[],
  authenticatedRequests: 0,
  checkedPermissions: [] as string[][],
  checkedFeatures: [] as string[],
  checkedTenants: [] as string[],
  signedIn: true,
}

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => {
    state.authenticatedRequests += 1
    if (!state.signedIn) throw new ApiError(401, "Authentication required")
    return { tenantId: TENANT, userId: "user-1", email: "staff@example.test", roles: [], session: null }
  },
}))

mock.module("#lib/server/department-auth.ts", () => ({
  requireAnyPermission: async (_request: Request, permissions: readonly string[]) => {
    state.checkedPermissions.push([...permissions])
    throw new ApiError(403, "Insufficient permissions")
  },
}))

mock.module("#lib/server/license-features.ts", () => ({
  requireLicenseFeature: async (tenantId: string, feature: string) => {
    state.checkedTenants.push(tenantId)
    state.checkedFeatures.push(feature)
    throw new ApiError(403, featureAccessMessage("needs_enterprise") ?? "")
  },
}))

mock.module("#lib/enterprise-ui/loaders/bot-hosts.ts", () => ({
  loadBotHostView: async (key: string) => {
    state.requestedViews.push(key)
    return null
  },
}))

const { default: Fixture } = await import("../../../test-support/EnterpriseViewFixture.svelte")

type ShellModules = {
  readonly server: { load: (event: unknown) => Promise<unknown> }
  readonly universal: { load: (event: unknown) => Promise<Record<string, unknown>> }
  readonly page: Parameters<typeof render>[0]
}

async function shellModules(route: string): Promise<ShellModules> {
  return {
    server: await import(`./${route}/+page.server.ts`),
    universal: await import(`./${route}/+page.ts`),
    page: (await import(`./${route}/+page.svelte`)).default,
  }
}

function pageEvent(route: string) {
  const url = new URL(`http://localhost/account/${route}`)
  return { request: new Request(url), url, params: {} }
}

async function caught(run: () => Promise<unknown>): Promise<unknown> {
  return run().then(
    () => null,
    (error: unknown) => error,
  )
}

function decode(html: string): string {
  return html.replaceAll("&amp;", "&").replaceAll("&#39;", "'").replaceAll("&quot;", '"')
}

beforeEach(() => {
  state.requestedViews = []
  state.authenticatedRequests = 0
  state.checkedPermissions = []
  state.checkedFeatures = []
  state.checkedTenants = []
  state.signedIn = true
})

describe("account bot route shells", () => {
  for (const shell of ACCOUNT_SHELLS) {
    const label = `/account/${shell.route}`

    it(`${label}: the server load needs only a signed-in user and gates on the botHosts licence flag`, async () => {
      const { server } = await shellModules(shell.route)
      const error = await caught(() => server.load(pageEvent(shell.route)))
      expect(isHttpError(error, 403)).toBe(true)
      if (!isHttpError(error)) return
      expect(error.body.code).toBe("license_required")
      expect(error.body.featureLabel).toBe(shell.label)
      expect(state.authenticatedRequests).toBe(1)
      expect(state.checkedPermissions).toEqual([])
      expect(state.checkedFeatures).toEqual(["botHosts"])
      expect(state.checkedTenants).toEqual([TENANT])
    })

    it(`${label}: the server load answers 401 before the licence check when nobody is signed in`, async () => {
      state.signedIn = false
      const { server } = await shellModules(shell.route)
      const error = await caught(() => server.load(pageEvent(shell.route)))
      expect(isHttpError(error, 401)).toBe(true)
      expect(state.checkedFeatures).toEqual([])
    })

    it(`${label}: the universal load asks for the "${shell.key}" view and passes the data through`, async () => {
      const { universal } = await shellModules(shell.route)
      const result = await universal.load({ data: { marker: "server-data" } })
      expect(result).toEqual({ marker: "server-data", enterpriseView: null })
      expect(state.requestedViews).toEqual([shell.key])
    })

    it(`${label}: the page renders the Enterprise edition card when the view is absent`, async () => {
      const { page } = await shellModules(shell.route)
      const { body } = render(page, { props: { data: { enterpriseView: null }, form: null } })
      expect(body).toContain('data-testid="enterprise-required"')
      expect(body).toContain('data-variant="edition"')
      expect(decode(body)).toContain(ENTERPRISE_EDITION_MESSAGE)
      expect(decode(body)).toContain(shell.label)
    })

    it(`${label}: the page renders the Enterprise view when it is installed`, async () => {
      const { page } = await shellModules(shell.route)
      const { body } = render(page, { props: { data: { enterpriseView: Fixture }, form: null } })
      expect(body).toContain('data-testid="fixture-view"')
      expect(body).not.toContain('data-testid="enterprise-required"')
    })
  }
})
