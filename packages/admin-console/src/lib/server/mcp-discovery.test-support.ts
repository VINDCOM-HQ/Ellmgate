import type { McpAuthorizationDiscovery } from "./mcp-discovery-metadata"
import type { McpExistingToolRow, McpToolIngestPlan } from "./mcp-discovery-ingest"
import {
  type McpDiscoveryDependencies,
  type McpDiscoveryServerRow,
  type McpDiscoveryStore,
  type McpDiscoveryRecordWrite,
  type McpAuthorizationServerWrite,
} from "./mcp-discovery"

export const TENANT = "a0000000-0000-1000-8000-000000000001"
export const FOREIGN_TENANT = "b0000000-0000-1000-8000-000000000002"
export const SERVER_ID = "c0000000-0000-1000-8000-000000000003"
export const OBSERVER_ROW_ID = "d0000000-0000-1000-8000-000000000004"
export const NOW = new Date("2026-09-07T12:00:00.000Z")
export const OBSERVER_TOKEN = "Bearer super-secret-observer-token"

export const ADMIN = { userId: "idp-user-1", email: "admin@example.com", isInteractive: true }

export interface Recorder {
  readonly plans: McpToolIngestPlan[]
  readonly discoveryWrites: McpDiscoveryRecordWrite[]
  readonly authorizationWrites: McpAuthorizationServerWrite[]
  readonly listCalls: Array<{ url: string; headers: Record<string, string> }>
  readonly loadedServers: Array<{ tenantId: string; serverId: string }>
  readonly authorizationCalls: Array<{ mcpUrl: string }>
  readonly tenantUserLookups: Array<{ tenantId: string; userId: string }>
}

export function serverRow(overrides: Partial<McpDiscoveryServerRow> = {}): McpDiscoveryServerRow {
  return {
    id: SERVER_ID,
    tenantId: TENANT,
    slug: "acme",
    name: "Acme",
    type: "remote",
    url: "https://mcp.acme.example/mcp",
    enabled: true,
    credentialMode: "tenant_shared",
    headersEnc: JSON.stringify({ Authorization: "Bearer tenant-shared-token" }),
    connectTimeoutMs: 30_000,
    ...overrides,
  }
}

export function authorizationDiscovery(): McpAuthorizationDiscovery {
  return {
    prm: {
      resource: "https://mcp.acme.example/mcp",
      authorizationServers: ["https://mcp.acme.example"],
      scopesSupported: ["read"],
      sourceUrl: "https://mcp.acme.example/.well-known/oauth-protected-resource/mcp",
      crossOriginPointerRejected: false,
      raw: {},
    },
    authorizationServer: {
      issuer: "https://mcp.acme.example",
      authorizationEndpoint: "https://mcp.acme.example/authorize",
      tokenEndpoint: "https://mcp.acme.example/token",
      revocationEndpoint: null,
      registrationEndpoint: null,
      jwksUri: null,
      scopesSupported: ["read"],
      codeChallengeMethodsSupported: ["S256"],
      issuerParameterSupported: false,
      cimdSupported: false,
      idJagProfileSupported: false,
      serviceDocumentation: null,
      discoverySource: "oauth_authorization_server",
      pinnedOrigin: "https://mcp.acme.example",
      metadataHash: "f".repeat(64),
      raw: {},
    },
    error: null,
  }
}

export function makeHarness(options: {
  server?: McpDiscoveryServerRow | null
  existing?: McpExistingToolRow[]
  tools?: unknown[]
  listError?: unknown
  observerRowId?: string | null
  tenantUserRowId?: string | null
  authorization?: McpAuthorizationDiscovery
  truncated?: boolean
}): { dependencies: McpDiscoveryDependencies; recorder: Recorder } {
  const recorder: Recorder = {
    plans: [],
    discoveryWrites: [],
    authorizationWrites: [],
    listCalls: [],
    loadedServers: [],
    authorizationCalls: [],
    tenantUserLookups: [],
  }

  const store: McpDiscoveryStore = {
    async loadServer(tenantId, serverId) {
      recorder.loadedServers.push({ tenantId, serverId })
      const row = options.server === undefined ? serverRow() : options.server
      if (!row) return null
      return row.tenantId === tenantId ? row : null
    },
    async loadHeaders(row) {
      return row.headersEnc ? (JSON.parse(row.headersEnc) as Record<string, string>) : {}
    },
    async loadExistingTools() {
      return options.existing ?? []
    },
    async resolveObserverUserId() {
      return options.observerRowId === undefined ? OBSERVER_ROW_ID : options.observerRowId
    },
    async findTenantUserId(tenantId, userId) {
      recorder.tenantUserLookups.push({ tenantId, userId })
      return options.tenantUserRowId === undefined ? userId : options.tenantUserRowId
    },
    async applyToolPlan(input) {
      recorder.plans.push(input.plan)
    },
    async upsertDiscoveryRecord(input) {
      recorder.discoveryWrites.push(input)
      return { catalogueVersion: input.catalogueChanged ? 7 : 6 }
    },
    async upsertAuthorizationServer(input) {
      recorder.authorizationWrites.push(input)
    },
  }

  const dependencies: McpDiscoveryDependencies = {
    store,
    now: () => NOW,
    listTools: async (input) => {
      recorder.listCalls.push({ url: input.url, headers: input.headers })
      if (options.listError) throw options.listError
      return {
        tools: options.tools ?? [],
        truncated: options.truncated ?? false,
        serverInfo: { name: "acme-mcp", version: "4.2.0", title: "Acme" },
        instructions: "Use responsibly.",
        capabilities: { tools: { listChanged: true } },
        protocolVersion: "2025-11-25",
      }
    },
    discoverAuthorization: async (input) => {
      recorder.authorizationCalls.push({ mcpUrl: input.mcpUrl })
      return options.authorization ?? authorizationDiscovery()
    },
  }

  return { dependencies, recorder }
}

export function wireTool(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "create_issue",
    description: "Creates an issue.",
    inputSchema: { type: "object" },
    ...overrides,
  }
}
