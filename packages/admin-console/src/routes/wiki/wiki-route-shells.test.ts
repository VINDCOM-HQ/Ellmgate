import { beforeEach, describe, expect, it, mock } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { isHttpError } from "@sveltejs/kit"
import { render } from "svelte/server"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"
import { ENTERPRISE_EDITION_MESSAGE } from "#lib/enterprise-ui/edition-copy.ts"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"

registerSvelteSsr()

const TENANT = "11110000-0000-4000-8000-000000000001"

const WIKI_SHELLS = [
  { route: "", key: "home" },
  { route: "activity", key: "activity" },
  { route: "audit", key: "audit" },
  { route: "graph", key: "graph" },
  { route: "operations/lab", key: "opsLab" },
  { route: "operations/librarian", key: "opsLibrarian" },
  { route: "operations/retrieval", key: "opsRetrieval" },
  { route: "operations/runtime", key: "opsRuntime" },
  { route: "operations/sessions", key: "opsSessions" },
  { route: "overview", key: "overview" },
  { route: "page/[page]", key: "page" },
  { route: "policy", key: "policy" },
  { route: "review", key: "review" },
  { route: "source-compiler", key: "sourceCompiler" },
  { route: "source-compiler/[candidateId]", key: "sourceCandidate" },
  { route: "source-compiler/intake", key: "sourceIntake" },
] as const

const state = { requestedViews: [] as string[] }

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => ({
    tenantId: TENANT,
    userId: "user-1",
    email: "user@example.test",
    roles: [],
    session: null,
  }),
}))

mock.module("#lib/server/enterprise/loaders/hivemind-console.ts", () => ({
  loadHiveMindConsole: async () => {
    throw new EnterpriseEditionRequired()
  },
}))

mock.module("#lib/enterprise-ui/loaders/wiki.ts", () => ({
  loadWikiView: async (key: string) => {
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
  const url = new URL(`http://localhost/wiki/${route.replace(/\[(\w+)\]/g, "sample")}`)
  return {
    request: new Request(url),
    url,
    params: { page: "sample", candidateId: "66660000-0000-4000-8000-000000000006" },
    parent: async () => ({ tenantId: TENANT, isAdmin: true, hiveMindEntitled: true, courierConfigured: true }),
  }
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
})

describe("wiki route shells without the Enterprise edition", () => {
  for (const shell of WIKI_SHELLS) {
    const label = `/wiki${shell.route === "" ? "" : `/${shell.route}`}`

    it(`${label}: the server load answers 403 license_required`, async () => {
      const { server } = await shellModules(shell.route)
      const error = await caught(() => server.load(pageEvent(shell.route)))
      expect(isHttpError(error, 403)).toBe(true)
      if (!isHttpError(error)) return
      expect(error.body.code).toBe("license_required")
      expect(error.body.message).not.toMatch(/node_modules|[\\/]src[\\/]|ee[\\/]/)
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
      expect(body).toContain("HiveMind Wiki")
    })

    it(`${label}: the page renders the Enterprise view when it is installed`, async () => {
      const { page } = await shellModules(shell.route)
      const { body } = render(page, { props: { data: { enterpriseView: Fixture }, form: null } })
      expect(body).toContain('data-testid="fixture-view"')
      expect(body).not.toContain('data-testid="enterprise-required"')
    })
  }
})

describe("every wiki page without the HiveMind package", () => {
  it("renders the HiveMind Wiki Enterprise edition card on every wiki page and never the Enterprise view", async () => {
    for (const shell of WIKI_SHELLS) {
      const { page } = await shellModules(shell.route)
      const { body } = render(page, { props: { data: { enterpriseView: null }, form: null } })
      expect({
        route: shell.route,
        card: body.includes('data-testid="enterprise-required"') && body.includes('data-variant="edition"'),
        label: body.includes("HiveMind Wiki"),
        view: body.includes('data-testid="fixture-view"'),
      }).toEqual({ route: shell.route, card: true, label: true, view: false })
    }
    expect(WIKI_SHELLS.length).toBe(16)
  })
})

describe("wiki layout", () => {
  it("stays a pass-through shell with no navigation of its own", () => {
    const layout = readFileSync(join(import.meta.dir, "+layout.svelte"), "utf8")
    expect(layout).not.toContain("<nav")
    expect(layout).not.toContain("ei-nav")
    expect(layout).toContain("{@render children")
  })
})
