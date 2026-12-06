import { z } from "zod"
import type { McpDiscoveryStatus } from "#schema"
import { logger } from "./server-logger"
import { mcpAutomaticDiscoveryEnabled } from "./mcp-discovery-cadence"
import { MCP_MAX_TOOLS_PER_SERVER } from "./mcp-discovery-ingest"
import {
  runMcpDiscovery,
  type McpDiscoveryErrorCode,
  type McpDiscoveryOutcome,
  type McpDiscoveryRequest,
  type McpObservedCatalogueEvidence,
} from "./mcp-discovery"
import type { McpServerIdentity } from "./mcp-jsonrpc-client"
import { MCP_DISCOVERY_SERVICE_ACTOR_ID, automaticDiscoveryIsWorthAuditing } from "./mcp-discovery-scheduler"
import { createMcpObservedCatalogueStore } from "./mcp-observed-catalogue-store"

export const MCP_OBSERVED_CATALOGUE_MAX_TOOLS = MCP_MAX_TOOLS_PER_SERVER

export const MCP_OBSERVED_CATALOGUE_MAX_BODY_BYTES = 4 * 1_048_576

export const MCP_OBSERVED_CATALOGUE_TRIGGER = "gateway_observed"

const MAX_INSTRUCTIONS_LENGTH = 65_536

export const MCP_OBSERVED_CATALOGUE_MAX_SERVER_INFO_BYTES = 256 * 1_024

export const MCP_OBSERVED_CATALOGUE_MAX_CAPABILITIES_BYTES = 65_536

const SERVER_INFO_TOO_LARGE = "serverInfo is larger than this deployment accepts"

const CAPABILITIES_TOO_LARGE = "capabilities is larger than this deployment accepts"

function withinSerialisedBytes(maxBytes: number): (value: unknown) => boolean {
  return (value) => new TextEncoder().encode(JSON.stringify(value) ?? "").length <= maxBytes
}

const SERVER_IDENTITY_COLUMN_WIDTHS = { name: 255, version: 64, title: 255 } as const

function fitted(value: string | undefined, width: number): string | undefined {
  return value === undefined ? undefined : value.slice(0, width)
}

function storedServerIdentity(announced: { name?: string; version?: string; title?: string }): McpServerIdentity {
  const name = fitted(announced.name, SERVER_IDENTITY_COLUMN_WIDTHS.name)
  const version = fitted(announced.version, SERVER_IDENTITY_COLUMN_WIDTHS.version)
  const title = fitted(announced.title, SERVER_IDENTITY_COLUMN_WIDTHS.title)
  return {
    ...(name === undefined ? {} : { name }),
    ...(version === undefined ? {} : { version }),
    ...(title === undefined ? {} : { title }),
  }
}

const announcedServerIdentitySchema = z
  .looseObject({
    name: z.string().optional(),
    version: z.string().optional(),
    title: z.string().optional(),
  })
  .refine(withinSerialisedBytes(MCP_OBSERVED_CATALOGUE_MAX_SERVER_INFO_BYTES), SERVER_INFO_TOO_LARGE)
  .transform(storedServerIdentity)

const announcedCapabilitiesSchema = z
  .record(z.string(), z.unknown())
  .refine(withinSerialisedBytes(MCP_OBSERVED_CATALOGUE_MAX_CAPABILITIES_BYTES), CAPABILITIES_TOO_LARGE)

export const mcpObservedCatalogueBodySchema = z.strictObject({
  observedByUserId: z.uuid(),
  protocolVersion: z.string().min(1).max(32).nullish(),
  serverInfo: announcedServerIdentitySchema.nullish(),
  instructions: z.string().max(MAX_INSTRUCTIONS_LENGTH).nullish(),
  capabilities: announcedCapabilitiesSchema.nullish(),
  tools: z.array(z.unknown()).min(1).max(MCP_OBSERVED_CATALOGUE_MAX_TOOLS),
})

export type McpObservedCatalogueBody = z.infer<typeof mcpObservedCatalogueBodySchema>

export function observedCatalogueEvidence(body: McpObservedCatalogueBody): McpObservedCatalogueEvidence {
  return {
    observedByUserId: body.observedByUserId,
    protocolVersion: body.protocolVersion ?? null,
    serverInfo: body.serverInfo ?? null,
    instructions: body.instructions ?? null,
    capabilities: body.capabilities ?? {},
    tools: body.tools,
  }
}

export type McpObservedCatalogueCode = McpDiscoveryErrorCode | "discovery_disabled"

const DISABLED_MESSAGE = "Automatic MCP discovery is switched off on this deployment"

export interface McpObservedCatalogueAuditEntry {
  readonly tenantId: string
  readonly mcpServerId: string
  readonly observedByUserId: string
  readonly discoveryStatus: McpDiscoveryStatus
  readonly catalogueVersion: number
  readonly added: number
  readonly notObserved: number
  readonly definitionDrift: number
  readonly descriptionDrift: number
  readonly rejected: number
  readonly flagged: number
  readonly submitted: number
  readonly truncated: boolean
  readonly errorCode: string | null
}

export interface McpObservedCatalogueStore {
  recordAudit(entry: McpObservedCatalogueAuditEntry): Promise<void>
}

export interface McpObservedCatalogueDependencies {
  readonly store: McpObservedCatalogueStore
  readonly runDiscovery: (request: McpDiscoveryRequest) => Promise<McpDiscoveryOutcome>
  readonly automaticDiscoveryEnabled: () => boolean
}

export interface McpObservedCatalogueSummary {
  readonly status: McpDiscoveryStatus
  readonly catalogueVersion: number
  readonly added: number
  readonly notObserved: number
  readonly definitionDrift: number
  readonly descriptionDrift: number
  readonly rejected: number
  readonly flagged: number
  readonly unchanged: number
  readonly truncated: boolean
}

export interface McpObservedCatalogueResult {
  readonly summary: McpObservedCatalogueSummary
  readonly error: { code: McpObservedCatalogueCode; message: string } | null
}

export interface McpObservedCatalogueRequest {
  readonly tenantId: string
  readonly mcpServerId: string
  readonly evidence: McpObservedCatalogueEvidence
  readonly dependencies?: Partial<McpObservedCatalogueDependencies>
}

function defaultDependencies(): McpObservedCatalogueDependencies {
  return {
    store: createMcpObservedCatalogueStore(),
    runDiscovery: runMcpDiscovery,
    automaticDiscoveryEnabled: mcpAutomaticDiscoveryEnabled,
  }
}

function summarise(outcome: McpDiscoveryOutcome): McpObservedCatalogueSummary {
  return {
    status: outcome.status,
    catalogueVersion: outcome.catalogueVersion,
    added: outcome.added.length,
    notObserved: outcome.notObserved.length,
    definitionDrift: outcome.definitionDrift.length,
    descriptionDrift: outcome.descriptionDrift.length,
    rejected: outcome.rejected.length,
    flagged: outcome.flaggedDescriptions.length,
    unchanged: outcome.unchanged,
    truncated: outcome.truncated,
  }
}

function disabledResult(): McpObservedCatalogueResult {
  return {
    summary: {
      status: "pending",
      catalogueVersion: 0,
      added: 0,
      notObserved: 0,
      definitionDrift: 0,
      descriptionDrift: 0,
      rejected: 0,
      flagged: 0,
      unchanged: 0,
      truncated: false,
    },
    error: { code: "discovery_disabled", message: DISABLED_MESSAGE },
  }
}

function auditEntry(input: {
  tenantId: string
  mcpServerId: string
  observedByUserId: string
  submitted: number
  outcome: McpDiscoveryOutcome
}): McpObservedCatalogueAuditEntry {
  return {
    tenantId: input.tenantId,
    mcpServerId: input.mcpServerId,
    observedByUserId: input.observedByUserId,
    discoveryStatus: input.outcome.status,
    catalogueVersion: input.outcome.catalogueVersion,
    added: input.outcome.added.length,
    notObserved: input.outcome.notObserved.length,
    definitionDrift: input.outcome.definitionDrift.length,
    descriptionDrift: input.outcome.descriptionDrift.length,
    rejected: input.outcome.rejected.length,
    flagged: input.outcome.flaggedDescriptions.length,
    submitted: input.submitted,
    truncated: input.outcome.truncated,
    errorCode: input.outcome.error?.code ?? null,
  }
}

async function recordAudit(store: McpObservedCatalogueStore, entry: McpObservedCatalogueAuditEntry): Promise<void> {
  try {
    await store.recordAudit(entry)
  } catch (error) {
    logger.error("mcp observed catalogue audit write failed", {
      mcpServerId: entry.mcpServerId,
      error: error,
    })
  }
}

export async function ingestObservedMcpCatalogue(
  request: McpObservedCatalogueRequest,
): Promise<McpObservedCatalogueResult> {
  const dependencies: McpObservedCatalogueDependencies = { ...defaultDependencies(), ...request.dependencies }
  if (!dependencies.automaticDiscoveryEnabled()) return disabledResult()

  const outcome = await dependencies.runDiscovery({
    tenantId: request.tenantId,
    serverId: request.mcpServerId,
    actor: { userId: MCP_DISCOVERY_SERVICE_ACTOR_ID, email: "", isInteractive: false },
    observedCatalogue: request.evidence,
  })

  if (automaticDiscoveryIsWorthAuditing(outcome)) {
    await recordAudit(
      dependencies.store,
      auditEntry({
        tenantId: request.tenantId,
        mcpServerId: request.mcpServerId,
        observedByUserId: request.evidence.observedByUserId,
        submitted: request.evidence.tools.length,
        outcome,
      }),
    )
  }

  return { summary: summarise(outcome), error: outcome.error }
}
