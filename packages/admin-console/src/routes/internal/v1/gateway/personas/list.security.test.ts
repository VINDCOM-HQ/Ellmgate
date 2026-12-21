import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { FOREIGN_TENANT_ID, HOME_TENANT_ID, createFakeDb } from "#lib/server/route-access.test-fixture.ts"
import { useUnlimitedEdition } from "#lib/server/edition-limit.test-support.ts"

useUnlimitedEdition()

const SERVICE_TOKEN = "gateway-service-token-for-tests"
let assistantNames: ReadonlySet<string> = new Set()

const row = (tenantId: string, name: string, extra: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-${Buffer.from(name).toString("hex").padEnd(12, "0").slice(0, 12)}`,
  tenantId,
  prompt: `You are ${name}.`,
  model: null,
  name,
  description: null,
  mode: "primary",
  hidden: false,
  enabled: true,
  permission: {},
  color: null,
  ...extra,
})

const tables = {
  tenant: [
    {
      id: HOME_TENANT_ID,
      idpDirectoryId: "home-directory",
      entraDirectoryId: "home-entra",
      isDeploymentTenant: true,
      defaultAgents: { webui: "researcher" },
      defaultPersonaName: null,
      consoleAssistantPersonaName: null,
      disabledNativeAgents: [],
    },
    {
      id: FOREIGN_TENANT_ID,
      idpDirectoryId: "foreign-directory",
      entraDirectoryId: "foreign-entra",
      isDeploymentTenant: false,
      defaultAgents: { webui: "outsider" },
      defaultPersonaName: null,
      consoleAssistantPersonaName: null,
      disabledNativeAgents: [],
    },
  ],
  agent_persona: [
    row(HOME_TENANT_ID, "researcher"),
    row(HOME_TENANT_ID, "writer"),
    row(HOME_TENANT_ID, "helper", { mode: "subagent" }),
    row(HOME_TENANT_ID, "retired", { enabled: false }),
    row(HOME_TENANT_ID, "secret", { hidden: true }),
    row(HOME_TENANT_ID, "assistant"),
    row(FOREIGN_TENANT_ID, "outsider"),
  ],
}
const fake = createFakeDb(tables)

mock.module("#db", () => ({ db: fake.db }))
mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: (request: Request) => {
    if (request.headers.get("authorization") !== `Bearer ${SERVICE_TOKEN}`) throw new ApiError(401, "unauthorized")
  },
}))
mock.module("#lib/server/assistant-persona.ts", () => ({
  getConsoleAssistantExcludeNames: async () => assistantNames,
}))

const route = await import("./+server")
const { requiresCsrfCheck } = await import("#lib/server/request-path.ts")

type Persona = { name: string; systemPrompt: string; description: string | null; mode: string | null }

function list(query = "", headers: Record<string, string> = { authorization: `Bearer ${SERVICE_TOKEN}` }) {
  const url = `http://localhost/internal/v1/gateway/personas${query}`
  return route.GET({ request: new Request(url, { headers }), url: new URL(url), params: {} } as never)
}

async function names(query: string): Promise<string[]> {
  const response = await list(query)
  expect(response.status).toBe(200)
  return ((await response.json()) as { data: Persona[] }).data.map((persona) => persona.name)
}

describe("gateway persona collection", () => {
  beforeEach(() => {
    assistantNames = new Set()
    tables.tenant[0] = { ...tables.tenant[0]!, isDeploymentTenant: true }
  })

  it("returns 401 without the gateway service token, including a cookie-only caller", async () => {
    expect((await list("?selectable=true", {})).status).toBe(401)
    expect((await list("?selectable=true", { authorization: "Bearer wrong" })).status).toBe(401)
    expect((await list("?selectable=true", { cookie: "__session=abc" })).status).toBe(401)
  })

  it("is a read-only service route, so the cookie CSRF token never applies", () => {
    expect(requiresCsrfCheck(`/internal/v1/gateway/personas`, "GET")).toBe(false)
  })

  it("lists only enabled, visible primary personas when filtered to selectable", async () => {
    const response = await list("?selectable=true")
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = (await response.json()) as { data: Persona[] }
    expect(Array.isArray(body.data)).toBe(true)
    expect(body.data.map((persona) => persona.name)).toEqual(["assistant", "researcher", "writer"])
  })

  it("lists every persona of the deployment tenant without a filter", async () => {
    expect(await names("")).toEqual(["assistant", "helper", "researcher", "retired", "secret", "writer"])
  })

  it("finds one persona by name, including one that is not selectable, with its system prompt", async () => {
    const response = await list("?name=retired")
    const body = (await response.json()) as { data: Persona[] }
    expect(body.data).toHaveLength(1)
    expect(body.data[0]?.systemPrompt).toBe("You are retired.")
    expect(await names("?name=retired&selectable=true")).toEqual([])
    expect(await names("?name=ghost")).toEqual([])
  })

  it("never lists the console assistant persona", async () => {
    assistantNames = new Set(["assistant"])
    expect(await names("?selectable=true")).not.toContain("assistant")
    expect(await names("?name=assistant")).toEqual([])
  })

  it("serves only the deployment tenant, so a foreign tenant's personas never leak (IDOR)", async () => {
    expect(await names("?name=outsider")).toEqual([])
    const response = await list("")
    expect(JSON.stringify(await response.json())).not.toContain("outsider")
  })

  it("answers 400 to an invalid, unknown or repeated query parameter", async () => {
    for (const query of [
      `?name=${"p".repeat(129)}`,
      "?name=",
      "?selectable=yes",
      "?selectable=false",
      "?app=webui",
      "?name=a&name=b",
      "?offset=1",
    ]) {
      expect({ query, status: (await list(query)).status }).toEqual({ query, status: 400 })
    }
  })

  it("fails closed before a deployment tenant is configured", async () => {
    tables.tenant[0] = { ...tables.tenant[0]!, isDeploymentTenant: false }
    const response = await list("?selectable=true")
    expect(response.status).toBe(503)
    expect(JSON.stringify(await response.json())).not.toContain("outsider")
  })
})
