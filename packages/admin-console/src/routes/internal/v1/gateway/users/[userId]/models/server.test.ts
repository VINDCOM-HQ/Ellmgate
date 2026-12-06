import { describe, it, expect, mock, beforeEach, afterAll } from "bun:test"
import { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"

type Row = {
  providerId: string
  modelId: string
  allowedRoleIds: string[] | null
  providerConfigEnc: string | null
  modelOptions: unknown
}

let rows: Row[] = []
const license = { customModels: true }

mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => ({}),
  hasLicenseFeature: (_ctx: unknown, feature: string) => feature === "customModels" && license.customModels,
}))

mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: () => {},
}))

mock.module("#lib/server/gateway-tenant.ts", () => ({
  gatewayDeploymentTenantId: async () => "t1",
}))

let roleSets: string[][] = [[]]

mock.module("#lib/server/gateway-roles.ts", () => ({
  parseGroupsHeader: () => [],
  parseActingRoleIdsHeader: () => [],
  parsePrincipalHeader: (id: string) => id,
  resolveEffectiveRoleIds: async () => roleSets[0] ?? [],
  withActingPersonRoles: async () => roleSets,
}))

mock.module("#lib/server/secret-fields.ts", () => ({
  readTenantField: async <T>(enc: string | null, _tenantId: string, fallback: T): Promise<T> =>
    enc ? (JSON.parse(enc) as T) : fallback,
}))

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: async () => rows,
      }),
    }),
  }),
}))

const catalogue = {
  "fireworks-ai": {
    id: "fireworks-ai",
    name: "Fireworks",
    models: {
      "accounts/fireworks/models/glm-5p3": {
        id: "accounts/fireworks/models/glm-5p3",
        name: "GLM 5.3",
        modalities: { input: ["text"], output: ["text"] },
      },
      "accounts/fireworks/models/vision": {
        id: "accounts/fireworks/models/vision",
        name: "Vision",
        modalities: { input: ["text", "image"], output: ["text"] },
      },
    },
  },
}

mock.module("#lib/server/models-dev.ts", () => ({
  getModelsDevData: async () => catalogue,
  findModelInfo: (data: Record<string, { models: Record<string, unknown> }>, providerId: string, modelId: string) =>
    data[providerId]?.models[modelId] ?? null,
}))

const { GET } = await import("./+server")

function row(
  providerId: string,
  modelId: string,
  providerConfig: Record<string, unknown>,
  modelOptions: unknown = {},
): Row {
  return { providerId, modelId, allowedRoleIds: [], providerConfigEnc: JSON.stringify(providerConfig), modelOptions }
}

type Handler = (event: { request: Request; params: Record<string, string>; url: URL }) => Promise<Response>

function call(search = "", headers: Record<string, string> = {}): Promise<Response> {
  const url = new URL(`http://localhost/internal/v1/gateway/users/u1/models${search}`)
  return (GET as unknown as Handler)({ request: new Request(url, { headers }), params: { userId: "u1" }, url })
}

async function listModels(search = ""): Promise<Array<{ providerId: string; modelId: string }>> {
  const response = await call(search)
  expect(response.status).toBe(200)
  const body = { models: ((await response.json()) as { data: Array<{ providerId: string; modelId: string }> }).data }
  return body.models
}

describe("gateway model allowlist", () => {
  beforeEach(() => {
    rows = []
    roleSets = [[]]
    license.customModels = true
  })

  it("serves a role-restricted model to an integration key only when the key's roles and its person's roles both allow it", async () => {
    rows = [
      { ...row("openai", "key-only", { apiKey: "k" }), allowedRoleIds: ["key-role"] },
      { ...row("openai", "person-only", { apiKey: "k" }), allowedRoleIds: ["person-role"] },
      { ...row("openai", "both", { apiKey: "k" }), allowedRoleIds: ["key-role", "person-role"] },
      row("openai", "open", { apiKey: "k" }),
    ]
    roleSets = [["key-role"], ["person-role"]]
    expect((await listModels()).map((model) => model.modelId)).toEqual(["both", "open"])
    roleSets = [["key-role"]]
    expect((await listModels()).map((model) => model.modelId)).toEqual(["key-only", "both", "open"])
  })

  it("serves the enforced advanced options of each model under the customModels licence", async () => {
    rows = [
      row("openai", "gpt-5", { apiKey: "k" }, { maxOutputTokens: 64, serviceTier: "flex", reasoning: true }),
      row("anthropic", "claude", { apiKey: "k" }, { reasoning: true }),
    ]
    const body = GatewayCatalogueApi.UserModelsResponse.parse(await (await call()).json())
    expect(body.data).toEqual([
      {
        providerId: "openai",
        modelId: "gpt-5",
        reasoning: true,
        modelOptions: { maxOutputTokens: 64, serviceTier: "flex" },
      },
      { providerId: "anthropic", modelId: "claude", reasoning: true },
    ])
  })

  it("serves the reasoning flag whatever the licence and leaves it off when the admin has not set it", async () => {
    license.customModels = false
    rows = [
      row("ollama", "plain", { authType: "local" }, { reasoning: true }),
      row("ollama", "gpt-oss", { authType: "local" }, { reasoning: false }),
      row("ollama", "unset", { authType: "local" }, {}),
    ]
    const body = GatewayCatalogueApi.UserModelsResponse.parse(await (await call()).json())
    expect(body.data).toEqual([
      { providerId: "ollama", modelId: "plain", reasoning: true },
      { providerId: "ollama", modelId: "gpt-oss", reasoning: false },
      { providerId: "ollama", modelId: "unset" },
    ])
  })

  it("serves the admin's input modalities override in place of the catalogue value, whatever the licence", async () => {
    license.customModels = false
    rows = [
      row("fireworks-ai", "accounts/fireworks/models/glm-5p3", { apiKey: "k" }, { inputModalities: ["image", "text"] }),
      row("fireworks-ai", "accounts/fireworks/models/vision", { apiKey: "k" }, { inputModalities: ["text"] }),
      row("ollama", "self-hosted", { authType: "local" }, { inputModalities: ["text", "pdf"] }),
    ]
    const body = GatewayCatalogueApi.UserModelsResponse.parse(await (await call()).json())
    expect(body.data).toEqual([
      { providerId: "fireworks-ai", modelId: "accounts/fireworks/models/glm-5p3", inputModalities: ["text", "image"] },
      { providerId: "fireworks-ai", modelId: "accounts/fireworks/models/vision", inputModalities: ["text"] },
      { providerId: "ollama", modelId: "self-hosted", inputModalities: ["text", "pdf"] },
    ])
  })

  it("serves no advanced options without the customModels licence", async () => {
    license.customModels = false
    rows = [row("openai", "gpt-5", { apiKey: "k" }, { maxOutputTokens: 64, serviceTier: "flex" })]
    const body = GatewayCatalogueApi.UserModelsResponse.parse(await (await call()).json())
    expect(body.data).toEqual([{ providerId: "openai", modelId: "gpt-5" }])
  })

  it("withholds a model whose stored options cannot be read rather than serving it unbounded", async () => {
    rows = [
      row("openai", "gpt-5", { apiKey: "k" }, { maxOutputTokens: "lots" }),
      row("openai", "gpt-5-mini", { apiKey: "k" }, {}),
    ]
    expect((await listModels()).map((model) => model.modelId)).toEqual(["gpt-5-mini"])
  })

  it("keeps API key and local models", async () => {
    rows = [
      row("fireworks", "llama", { apiKey: "fw-key" }),
      row("ollama", "qwen", { authType: "local", baseURL: "http://127.0.0.1:11434" }),
    ]
    expect((await listModels()).map((model) => model.modelId)).toEqual(["llama", "qwen"])
  })

  it("narrows to the integration key's models named in the allowedModelIds query", async () => {
    rows = [row("fireworks", "llama", { apiKey: "k" }), row("openai", "gpt-5", { apiKey: "k" })]
    expect(await listModels("?allowedModelIds=openai:gpt-5")).toEqual([{ providerId: "openai", modelId: "gpt-5" }])
  })

  it("ignores the retired allowed-models header", async () => {
    rows = [row("fireworks", "llama", { apiKey: "k" }), row("openai", "gpt-5", { apiKey: "k" })]
    const response = await call("", { "x-integration-allowed-models": "openai:gpt-5" })
    expect(((await response.json()) as { data: unknown[] }).data).toHaveLength(2)
  })

  it("carries the catalogue input modalities and leaves unknown models without them", async () => {
    rows = [
      row("fireworks-ai", "accounts/fireworks/models/glm-5p3", { apiKey: "k" }),
      row("fireworks-ai", "accounts/fireworks/models/vision", { apiKey: "k" }),
      row("openai", "gpt-5", { apiKey: "k" }),
    ]
    const response = await call()
    const body = GatewayCatalogueApi.UserModelsResponse.parse(await response.json())
    expect(body.data).toEqual([
      { providerId: "fireworks-ai", modelId: "accounts/fireworks/models/glm-5p3", inputModalities: ["text"] },
      { providerId: "fireworks-ai", modelId: "accounts/fireworks/models/vision", inputModalities: ["text", "image"] },
      { providerId: "openai", modelId: "gpt-5" },
    ])
  })

  it.each(["?allowedModelIds=bad", "?allowedModelIds=a:b,,c:d", "?other=1"])("refuses the query %s", async (search) => {
    rows = [row("openai", "gpt-5", { apiKey: "k" })]
    expect((await call(search)).status).toBe(400)
  })
})

afterAll(() => {
  mock.restore()
})
