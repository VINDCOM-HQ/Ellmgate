import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { FOREIGN_TENANT_ID, HOME_TENANT_ID, createFakeDb } from "#lib/server/route-access.test-fixture.ts"
import { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"
import { useUnlimitedEdition } from "#lib/server/edition-limit.test-support.ts"

useUnlimitedEdition()

const PRINCIPAL = "d1000000-0000-4000-8000-000000000001"
const ROLE = "c1000000-0000-4000-8000-000000000001"
const OTHER_ROLE = "c2000000-0000-4000-8000-000000000002"
const CREATED = new Date("2026-01-01T00:00:00Z")

function llmRow(tenantId: string, providerId: string, modelId: string, extra: Record<string, unknown> = {}) {
  const { providerConfig = { apiKey: "sk-test" }, ...rest } = extra
  return {
    id: crypto.randomUUID(),
    tenantId,
    providerId,
    modelId,
    modelType: "chat",
    enabled: true,
    allowedRoleIds: [],
    providerConfigEnc: JSON.stringify(providerConfig),
    pricing: null,
    createdAt: CREATED,
    ...rest,
  }
}

const tables: Record<string, Record<string, unknown>[]> = { llm_config: [], role: [] }
const fake = createFakeDb(tables)

let serviceAuthorised = true
let matchedRoleIds: string[] = []
let resolvedSubject: string | null = "idp-subject"
let resolvedOwner = false
const principalsSeen: Array<string | null> = []
const groupsSeen: Array<readonly string[]> = []

const modelsDev = {
  openai: {
    id: "openai",
    name: "OpenAI",
    env: ["OPENAI_API_KEY"],
    npm: "@ai-sdk/openai",
    api: "https://api.openai.com",
    models: {
      "gpt-old": {
        id: "gpt-old",
        name: "GPT Old",
        release_date: "2024-01-01",
        attachment: false,
        reasoning: false,
        temperature: true,
        tool_call: true,
        status: "deprecated",
        options: { store: false },
        headers: { "x-test": "1" },
        variants: { high: {} },
        limit: { context: 8000, output: 1000 },
      },
      "gpt-5": {
        id: "gpt-5",
        name: "GPT-5",
        release_date: "2025-08-07",
        attachment: true,
        reasoning: true,
        temperature: false,
        tool_call: true,
        options: {},
        limit: { context: 400000, output: 128000, input: 272000 },
        modalities: { input: ["text", "image", "pdf"], output: ["text"] },
      },
      "glm-text": {
        id: "glm-text",
        name: "GLM Text",
        release_date: "2025-01-01",
        tool_call: true,
        limit: { context: 128000, output: 8192 },
        modalities: { input: ["text"], output: ["text"] },
      },
    },
  },
}

mock.module("#db", () => ({ db: fake.db }))
mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: () => {
    if (!serviceAuthorised) throw new ApiError(401, "unauthorized")
  },
}))
mock.module("#lib/server/gateway-tenant.ts", () => ({
  gatewayDeploymentTenantId: async () => HOME_TENANT_ID,
}))
mock.module("#lib/server/principal-subject.ts", () => ({
  resolveCallerPrincipal: async (_tenantId: string, principal: string | null) => {
    principalsSeen.push(principal)
    return principal === null
      ? { subjectId: null, isOwner: false }
      : { subjectId: resolvedSubject, isOwner: resolvedOwner }
  },
}))
const actualRoleResolution = await import("#lib/server/subject-role-resolution.ts")
mock.module("#lib/server/subject-role-resolution.ts", () => ({
  ...actualRoleResolution,
  matchRolesForTenantSubject: async (input: { groups: readonly string[] }) => {
    groupsSeen.push(input.groups)
    return matchedRoleIds.map((id) => ({ id }))
  },
}))
mock.module("#lib/server/secret-fields.ts", () => ({
  readTenantField: async <T>(enc: string | null, _tenantId: string, fallback: T): Promise<T> =>
    enc ? (JSON.parse(enc) as T) : fallback,
}))
const actualModelsDev = await import("#lib/server/models-dev.ts")
mock.module("#lib/server/models-dev.ts", () => ({
  ...actualModelsDev,
  getModelsDevData: async () => modelsDev,
}))

const { GET } = await import("./+server")
const { requiresCsrfCheck } = await import("#lib/server/request-path.ts")

function chatProviders(userId: string, init: RequestInit = {}) {
  const url = `http://localhost/internal/v1/gateway/users/${userId}/chat-providers`
  return GET({ request: new Request(url, init), url: new URL(url), params: { userId } } as never)
}

async function catalogue(userId = PRINCIPAL): Promise<GatewayCatalogueApi.ChatProvider[]> {
  const response = await chatProviders(userId)
  expect(response.status).toBe(200)
  return GatewayCatalogueApi.ChatProvidersResponse.parse(await response.json()).data
}

const authTypes = (providers: GatewayCatalogueApi.ChatProvider[]) =>
  Object.fromEntries(providers.map((provider) => [provider.id, provider.authType]))

describe("gateway chat-providers list", () => {
  beforeEach(() => {
    serviceAuthorised = true
    matchedRoleIds = []
    resolvedSubject = "idp-subject"
    resolvedOwner = false
    principalsSeen.length = 0
    groupsSeen.length = 0
    tables.llm_config = [
      llmRow(HOME_TENANT_ID, "openai", "gpt-old"),
      llmRow(HOME_TENANT_ID, "openai", "gpt-5"),
      llmRow(HOME_TENANT_ID, "mistral", "mistral-large"),
    ]
    tables.role = []
  })

  it("answers an array of providers carrying only the fields the model pickers use", async () => {
    const response = await chatProviders(PRINCIPAL)
    const envelope = (await response.json()) as { data: unknown }
    expect(Object.keys(envelope as object)).toEqual(["data"])
    expect(Array.isArray(envelope.data)).toBe(true)
    const text = JSON.stringify(envelope.data)
    for (const dropped of ["connected", "oauthProviders", "env", "npm", '"api"', "options", "headers", "variants"]) {
      expect(text).not.toContain(dropped)
    }
    const parsed = GatewayCatalogueApi.ChatProvidersResponse.parse(envelope).data
    const openai = parsed.find((provider) => provider.id === "openai")
    expect(openai).toEqual({
      id: "openai",
      name: "OpenAI",
      models: {
        "gpt-old": { id: "gpt-old", name: "GPT Old", limit: { context: 8000, output: 1000 } },
        "gpt-5": {
          id: "gpt-5",
          name: "GPT-5",
          limit: { context: 400000, output: 128000 },
          inputModalities: ["text", "image", "pdf"],
        },
      },
      defaultModelId: "gpt-5",
      authType: "api_key",
    })
  })

  it("carries the catalogue input modalities so clients can tell a text-only model from an image model", async () => {
    tables.llm_config = [...tables.llm_config, llmRow(HOME_TENANT_ID, "openai", "glm-text")]
    const models = (await catalogue()).find((provider) => provider.id === "openai")?.models ?? {}
    expect(models["glm-text"]?.inputModalities).toEqual(["text"])
    expect(models["gpt-5"]?.inputModalities).toEqual(["text", "image", "pdf"])
    expect(models["gpt-old"]?.inputModalities).toBeUndefined()
  })

  it("carries the admin's input modalities override in place of the catalogue value", async () => {
    tables.llm_config = [
      llmRow(HOME_TENANT_ID, "openai", "glm-text", { modelOptions: { inputModalities: ["image", "text"] } }),
      llmRow(HOME_TENANT_ID, "openai", "gpt-5", { modelOptions: { inputModalities: ["text"] } }),
      llmRow(HOME_TENANT_ID, "openai", "gpt-old", { modelOptions: { inputModalities: ["text", "pdf"] } }),
    ]
    const models = (await catalogue()).find((provider) => provider.id === "openai")?.models ?? {}
    expect(models["glm-text"]?.inputModalities).toEqual(["text", "image"])
    expect(models["gpt-5"]?.inputModalities).toEqual(["text"])
    expect(models["gpt-old"]?.inputModalities).toEqual(["text", "pdf"])
  })

  it("defaults each provider to a model that is neither deprecated nor experimental", async () => {
    expect((await catalogue()).find((provider) => provider.id === "openai")?.defaultModelId).toBe("gpt-5")
  })

  it("defaults a provider to its first model added, whatever order the database returns the rows in", async () => {
    tables.llm_config = [
      llmRow(HOME_TENANT_ID, "mistral", "mistral-small", { createdAt: new Date("2026-01-03T00:00:00Z") }),
      llmRow(HOME_TENANT_ID, "mistral", "mistral-large", { createdAt: new Date("2026-01-02T00:00:00Z") }),
    ]
    expect((await catalogue()).find((provider) => provider.id === "mistral")?.defaultModelId).toBe("mistral-large")
  })

  it("names each provider's auth type for a resolved user", async () => {
    expect(authTypes(await catalogue())).toEqual({ openai: "api_key", mistral: "api_key" })
  })

  it("drops the reserved owner group, in any spelling, from a non-owner's forwarded groups", async () => {
    const response = await chatProviders(PRINCIPAL, {
      headers: { "x-user-groups": `${ReservedGroups.LOCAL_ADMIN_GROUP}, LOCAL_ADMIN_GROUP ,Local_Admin_Group\t,eng` },
    })
    expect(response.status).toBe(200)
    expect(groupsSeen).toEqual([["eng"]])
  })

  it("keeps the owner group for the owner, from the owner flag", async () => {
    resolvedOwner = true
    const response = await chatProviders(PRINCIPAL, {
      headers: { "x-user-groups": `${ReservedGroups.LOCAL_ADMIN_GROUP},eng` },
    })
    expect(response.status).toBe(200)
    expect(groupsSeen).toEqual([[ReservedGroups.LOCAL_ADMIN_GROUP, "eng"]])
  })

  it("names no auth type when the principal has no IdP subject", async () => {
    resolvedSubject = null
    expect(authTypes(await catalogue())).toEqual({ openai: null, mistral: null })
  })

  it("names no auth type for a stored config whose auth type is not a supported one", async () => {
    tables.llm_config = [
      llmRow(HOME_TENANT_ID, "openai", "gpt-5", { providerConfig: { apiKey: "k", authType: "oauth" } }),
    ]
    expect(authTypes(await catalogue())).toEqual({ openai: null })
  })

  it("returns 401 without the gateway service token and reads nothing", async () => {
    serviceAuthorised = false
    const response = await chatProviders(PRINCIPAL)
    expect(response.status).toBe(401)
    expect(principalsSeen).toEqual([])
  })

  it("is a bearer-only read: never CSRF-checked, and a cookie session is still 401", async () => {
    expect(requiresCsrfCheck(`/internal/v1/gateway/users/${PRINCIPAL}/chat-providers`, "GET")).toBe(false)
    serviceAuthorised = false
    const response = await chatProviders(PRINCIPAL, {
      headers: { cookie: "session=abc", "x-csrf-token": "abc" },
    })
    expect(response.status).toBe(401)
  })

  it("withholds a model restricted to a role the caller does not hold", async () => {
    tables.llm_config = [
      llmRow(HOME_TENANT_ID, "openai", "gpt-5", { allowedRoleIds: [OTHER_ROLE] }),
      llmRow(HOME_TENANT_ID, "mistral", "mistral-large"),
    ]
    matchedRoleIds = [ROLE]
    expect((await catalogue()).map((provider) => provider.id)).toEqual(["mistral"])
    matchedRoleIds = [OTHER_ROLE]
    expect((await catalogue()).map((provider) => provider.id).sort()).toEqual(["mistral", "openai"])
  })

  it("never lists a foreign-tenant model", async () => {
    tables.llm_config = [
      llmRow(HOME_TENANT_ID, "openai", "gpt-5"),
      llmRow(FOREIGN_TENANT_ID, "anthropic", "claude-foreign"),
    ]
    const text = JSON.stringify(await catalogue())
    expect(text).not.toContain("anthropic")
    expect(text).not.toContain("claude-foreign")
  })

  it("treats a malformed principal as no subject rather than trusting it", async () => {
    const parsed = await catalogue("not-a-uuid")
    expect(principalsSeen).toEqual([null])
    expect(authTypes(parsed)).toEqual({ openai: null, mistral: null })
  })
})

afterAll(() => {
  mock.restore()
})
