import { mock } from "bun:test"
import { UrlValidation } from "@vindcom/platform-core/security/url-validation"
import { mockAuditSigningKey } from "#lib/server/audit-signing.test-support.ts"

export const TENANT = "11110000-0000-4000-8000-000000000001"
export const FOREIGN_TENANT = "22220000-0000-4000-8000-000000000002"
export const SERVER_URL = "https://mcp.atlassian.com/v1/sse"
export const ISSUER = "https://mcp.atlassian.com"
export const REGISTRATION_ENDPOINT = "https://mcp.atlassian.com/v1/register"

export type Row = Record<string, unknown>

export const provisionState: {
  clientRows: Row[]
  inserts: Row[]
  gatewayUrl: string | undefined
  discoveryCalls: Array<Record<string, unknown>>
  discovery: Record<string, unknown>
  registrationCalls: Array<Record<string, unknown>>
  registrationResult: Record<string, unknown>
} = {
  clientRows: [],
  inserts: [],
  gatewayUrl: undefined,
  discoveryCalls: [],
  discovery: {},
  registrationCalls: [],
  registrationResult: {},
}

mockAuditSigningKey()

mock.module("#runtime-env", () => ({ env: () => ({ GATEWAY_URL: provisionState.gatewayUrl }) }))

mock.module("#db", () => ({
  db: () => ({
    select() {
      const builder = {
        from: () => builder,
        where: () => builder,
        then(resolve: (rows: Row[]) => unknown) {
          return Promise.resolve(resolve(provisionState.clientRows.map((row) => ({ ...row }))))
        },
      }
      return builder
    },
    insert() {
      return {
        values(values: Row) {
          provisionState.inserts.push(values)
          return { returning: async () => [{ id: "created-oauth-client", ...values }] }
        },
      }
    },
  }),
}))

mock.module("#schema", () => ({
  mcpOauthClientTable: {
    id: "id",
    tenantId: "tenantId",
    label: "label",
    issuer: "issuer",
    registrationMode: "registrationMode",
    clientId: "clientId",
    cimdDocumentUrl: "cimdDocumentUrl",
    enabled: "enabled",
  },
  mcpServerTable: { id: "id", tenantId: "tenantId", name: "name", slug: "slug" },
}))

mock.module("drizzle-orm", () => ({ eq: (col: unknown, val: unknown) => ({ col, val }) }))

mock.module("./secret-fields", () => ({
  encryptTenantField: async (value: unknown) => JSON.stringify(value),
  readTenantField: async (enc: string | null) => (enc ? JSON.parse(enc) : null),
}))

mock.module("./mcp-discovery-metadata", () => ({
  discoverMcpAuthorization: async (input: Record<string, unknown>) => {
    provisionState.discoveryCalls.push(input)
    return provisionState.discovery
  },
}))

export const REGISTRATION_ACCESS_TOKEN = "rat-do-not-log-me"
export const MANAGEMENT_URI = "https://mcp.atlassian.com/v1/register/issued-client"

mock.module("./mcp-oauth-dynamic-registration", () => ({
  registerMcpDynamicClient: async (input: Record<string, unknown>) => {
    provisionState.registrationCalls.push(input)
    return provisionState.registrationResult
  },
  isPermittedOutboundHttpsUrl: (url: string | null | undefined) => {
    if (typeof url !== "string" || url.trim().length === 0) return false
    try {
      UrlValidation.assertNotInternal(url.trim())
      return true
    } catch {
      return false
    }
  },
}))

export const {
  ensureOauthClientForPerUser,
  isPubliclyReachableHttpsUrl,
  previewMcpOauthRegistration,
  provisionMcpOauthClient,
  resolveGatewayOauthRedirectUri,
  selectMcpOauthRegistration,
} = await import("./mcp-oauth-client-provision")

export function authorizationServer(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    issuer: ISSUER,
    authorizationEndpoint: `${ISSUER}/authorize`,
    tokenEndpoint: `${ISSUER}/token`,
    registrationEndpoint: REGISTRATION_ENDPOINT,
    scopesSupported: ["read:me"],
    codeChallengeMethodsSupported: ["S256"],
    cimdSupported: false,
    idJagProfileSupported: false,
    ...overrides,
  }
}

export function selectionInput(overrides: Record<string, unknown> = {}) {
  return {
    issuer: ISSUER,
    codeChallengeMethodsSupported: ["S256"],
    registrationEndpoint: REGISTRATION_ENDPOINT,
    cimdSupported: false,
    cimdDocumentUrl: null,
    existingClients: [],
    ...overrides,
  } as Parameters<typeof selectMcpOauthRegistration>[0]
}

export function resetProvisionState(): void {
  provisionState.clientRows = []
  provisionState.inserts.length = 0
  provisionState.discoveryCalls = []
  provisionState.registrationCalls = []
  provisionState.registrationResult = {
    status: "registered",
    registration: {
      clientId: "issued-client",
      clientSecret: null,
      tokenEndpointAuthMethod: "none",
      registrationAccessToken: REGISTRATION_ACCESS_TOKEN,
      registrationClientUri: MANAGEMENT_URI,
    },
  }
  provisionState.gatewayUrl = "https://gateway.example.com"
  provisionState.discovery = {
    prm: { authorizationServers: [ISSUER], scopesSupported: ["read:jira-work"] },
    authorizationServer: authorizationServer(),
    error: null,
  }
}
