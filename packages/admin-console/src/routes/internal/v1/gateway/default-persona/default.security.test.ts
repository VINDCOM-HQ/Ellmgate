import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { FOREIGN_TENANT_ID, HOME_TENANT_ID, createFakeDb } from "#lib/server/route-access.test-fixture.ts"

const SERVICE_TOKEN = "gateway-service-token-for-tests"

const personaId = (name: string) =>
  `00000000-0000-4000-8000-${Buffer.from(name).toString("hex").padEnd(12, "0").slice(0, 12)}`

const row = (tenantId: string, name: string, extra: Record<string, unknown> = {}) => ({
  id: personaId(name),
  tenantId,
  name,
  prompt: `You are ${name}.`,
  mode: "primary",
  hidden: false,
  enabled: true,
  model: null,
  permission: {},
  ...extra,
})

const homeTenant = {
  id: HOME_TENANT_ID,
  idpDirectoryId: "home-directory",
  entraDirectoryId: "home-entra",
  isDeploymentTenant: true,
  defaultAgents: { webui: "researcher" },
  defaultPersonaName: "build",
  consoleAssistantPersonaName: null,
  disabledNativeAgents: [],
}

const tables = {
  tenant: [
    homeTenant,
    {
      id: FOREIGN_TENANT_ID,
      idpDirectoryId: "foreign-directory",
      entraDirectoryId: "foreign-entra",
      isDeploymentTenant: false,
      defaultAgents: { webui: "outsider" },
      defaultPersonaName: "outsider",
      consoleAssistantPersonaName: null,
      disabledNativeAgents: [],
    },
  ],
  agent_persona: [
    row(HOME_TENANT_ID, "build"),
    row(HOME_TENANT_ID, "researcher"),
    row(HOME_TENANT_ID, "writer"),
    row(HOME_TENANT_ID, "helper", { mode: "subagent" }),
    row(HOME_TENANT_ID, "retired", { enabled: false }),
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

const route = await import("./+server")
const { requiresCsrfCheck } = await import("#lib/server/request-path.ts")

type DefaultPersona = { name: string; systemPrompt: string }

function fetchDefault(query = "", headers: Record<string, string> = { authorization: `Bearer ${SERVICE_TOKEN}` }) {
  const url = `http://localhost/internal/v1/gateway/default-persona${query}`
  return route.GET({ request: new Request(url, { headers }), url: new URL(url), params: {} } as never)
}

function setTenant(change: Record<string, unknown>) {
  tables.tenant[0] = { ...homeTenant, ...change }
}

describe("tenant default persona for gateway chat", () => {
  beforeEach(() => setTenant({}))

  it("returns 401 without the gateway service token, including a cookie-only caller", async () => {
    expect((await fetchDefault("?app=webui", {})).status).toBe(401)
    expect((await fetchDefault("?app=webui", { authorization: "Bearer wrong" })).status).toBe(401)
    expect((await fetchDefault("?app=webui", { cookie: "__session=abc" })).status).toBe(401)
  })

  it("is a read-only service route, so the cookie CSRF token never applies", () => {
    expect(requiresCsrfCheck(`/internal/v1/gateway/default-persona`, "GET")).toBe(false)
  })

  it("returns the per-app default persona with its system prompt and no-store caching", async () => {
    const response = await fetchDefault("?app=webui")
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = ((await response.json()) as { data: DefaultPersona }).data
    expect(body.name).toBe("researcher")
    expect(body.systemPrompt).toBe("You are researcher.")
  })

  it("resolves the organisation default when the app has no explicit default", async () => {
    setTenant({ defaultAgents: {}, defaultPersonaName: "writer" })
    expect(((await (await fetchDefault("?app=webui")).json()) as { data: DefaultPersona }).data.name).toBe("writer")
    expect(((await (await fetchDefault()).json()) as { data: DefaultPersona }).data.name).toBe("writer")
    expect(((await (await fetchDefault("?app=organisation")).json()) as { data: DefaultPersona }).data.name).toBe(
      "writer",
    )
  })

  it("falls back to the tenant's own persona, by name, before a seeded built-in when nothing is configured", async () => {
    setTenant({ defaultAgents: {}, defaultPersonaName: null })
    expect(((await (await fetchDefault("?app=tui")).json()) as { data: DefaultPersona }).data.name).toBe("researcher")
    expect(((await (await fetchDefault("?app=organisation")).json()) as { data: DefaultPersona }).data.name).toBe(
      "researcher",
    )
  })

  it("keeps an explicit built-in organisation default", async () => {
    setTenant({ defaultAgents: {}, defaultPersonaName: "build" })
    expect(((await (await fetchDefault("?app=tui")).json()) as { data: DefaultPersona }).data.name).toBe("build")
  })

  it("skips a configured default that is disabled or a sub-agent", async () => {
    for (const name of ["retired", "helper", "ghost"]) {
      setTenant({ defaultAgents: { webui: name }, defaultPersonaName: "writer" })
      expect(((await (await fetchDefault("?app=webui")).json()) as { data: DefaultPersona }).data.name).toBe("writer")
    }
  })

  it("rejects an unknown app value", async () => {
    for (const app of ["mobile", "WEBUI", "", "webui%00"]) {
      expect((await fetchDefault(`?app=${app}`)).status).toBe(400)
    }
  })

  it("rejects an unknown or repeated query parameter", async () => {
    expect((await fetchDefault("?app=webui&name=build")).status).toBe(400)
    expect((await fetchDefault("?app=webui&app=tui")).status).toBe(400)
  })

  it("returns the full persona shape the gateway reads", async () => {
    const body = ((await (await fetchDefault("?app=webui")).json()) as { data: Record<string, unknown> }).data
    expect(Object.keys(body).sort()).toEqual(
      [
        "color",
        "description",
        "enabled",
        "hidden",
        "id",
        "mode",
        "model",
        "modelStrategy",
        "name",
        "permission",
        "routingRules",
        "systemPrompt",
      ].sort(),
    )
  })

  it("reports the default persona's model strategy and routing rules so the gateway can choose the model", async () => {
    const rule = {
      conditions: [{ type: "keyword_match", operator: "matches", value: "deploy" }],
      model: { providerId: "openai", modelId: "gpt-4o" },
      priority: 0,
    }
    const original = tables.agent_persona[1]
    tables.agent_persona[1] = row(HOME_TENANT_ID, "researcher", { modelStrategy: "routed", routingRules: [rule] })
    try {
      const body = ((await (await fetchDefault("?app=webui")).json()) as { data: Record<string, unknown> }).data
      expect(body.modelStrategy).toBe("routed")
      expect(body.routingRules).toEqual([rule])
    } finally {
      tables.agent_persona[1] = original
    }
  })

  it("serves only the deployment tenant, so a foreign tenant's persona never leaks (IDOR)", async () => {
    const response = await fetchDefault("?app=webui")
    expect(response.status).toBe(200)
    expect(JSON.stringify(await response.json())).not.toContain("outsider")
  })

  it("fails closed before a deployment tenant is configured", async () => {
    setTenant({ isDeploymentTenant: false })
    const response = await fetchDefault("?app=webui")
    expect(response.status).toBe(503)
    expect(JSON.stringify(await response.json())).not.toContain("outsider")
  })
})
