import { beforeEach, describe, expect, it, mock } from "bun:test"
import { isHttpError } from "@sveltejs/kit"
import { render } from "svelte/server"
import { featureAccessMessage } from "@vindcom/platform-core/schemas/license-access"
import { ApiError } from "#lib/server/api-utils.ts"
import { ENTERPRISE_EDITION_MESSAGE } from "#lib/enterprise-ui/edition-copy.ts"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"

registerSvelteSsr()

const TENANT = "33330000-0000-4000-8000-000000000003"

const EVALS_SHELLS = [
  { route: "", key: "overview", label: "Evaluations" },
  { route: "runs/[id]", key: "run", label: "Evaluation run" },
] as const

const state = {
  requestedViews: [] as string[],
  checkedPermissions: [] as string[][],
  checkedFeatures: [] as string[],
}

mock.module("#lib/server/department-auth.ts", () => ({
  requireAnyPermission: async (_request: Request, permissions: readonly string[]) => {
    state.checkedPermissions.push([...permissions])
    return { tenantId: TENANT, userId: "user-1", email: "admin@example.test", roles: [], session: null }
  },
}))

mock.module("#lib/server/license-features.ts", () => ({
  requireLicenseFeature: async (_tenantId: string, feature: string) => {
    state.checkedFeatures.push(feature)
    throw new ApiError(403, featureAccessMessage("needs_enterprise") ?? "")
  },
}))

mock.module("#lib/enterprise-ui/loaders/evaluations.ts", () => ({
  loadEvaluationsView: async (key: string) => {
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
  const dir = route === "" ? "." : `./${route}`
  return {
    server: await import(`${dir}/+page.server.ts`),
    universal: await import(`${dir}/+page.ts`),
    page: (await import(`${dir}/+page.svelte`)).default,
  }
}

function pageEvent(route: string) {
  const url = new URL(`http://localhost/evals/${route.replace(/\[(\w+)\]/g, "sample")}`)
  return { request: new Request(url), url, params: { id: "44440000-0000-4000-8000-000000000004" } }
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
  state.checkedPermissions = []
  state.checkedFeatures = []
})

describe("evaluations route shells", () => {
  for (const shell of EVALS_SHELLS) {
    const label = `/evals${shell.route === "" ? "" : `/${shell.route}`}`

    it(`${label}: the server load gates on AI configuration readers and the evaluations licence flag`, async () => {
      const { server } = await shellModules(shell.route)
      const error = await caught(() => server.load(pageEvent(shell.route)))
      expect(isHttpError(error, 403)).toBe(true)
      if (!isHttpError(error)) return
      expect(error.body.code).toBe("license_required")
      expect(error.body.featureLabel).toBe(shell.label)
      expect(state.checkedPermissions).toEqual([["manage_ai", "view_configuration"]])
      expect(state.checkedFeatures).toEqual(["evaluations"])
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
