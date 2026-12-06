import { zMcpInventoryTool } from "@ellmgate-ai/sdk/engine-zod"
import { z } from "zod"
import type { McpPendingAuthorisation } from "./pending-labels"

export const MCP_SERVER_STATES = ["ready", "needs_auth", "unavailable", "withheld", "stale", "unreachable"] as const

export type McpServerState = (typeof MCP_SERVER_STATES)[number]

export const MCP_SEVERITIES = ["read", "unknown", "destructive", "forced"] as const

export type McpSeverity = (typeof MCP_SEVERITIES)[number]

export type McpGate = "not_required" | "human"

export const MCP_INVENTORY_PROBLEMS = [
  "sign_in_required",
  "access_refused",
  "persona_unavailable",
  "gateway_unavailable",
] as const

export type McpInventoryProblem = (typeof MCP_INVENTORY_PROBLEMS)[number]

export type McpPlane =
  | { readonly kind: "fresh" }
  | { readonly kind: "pending" }
  | { readonly kind: "stale"; readonly ageMs: number; readonly maxAgeSeconds: number }
  | { readonly kind: "problem"; readonly problem: McpInventoryProblem }
  | { readonly kind: "unreachable" }

export type McpServerEntry = {
  readonly name: string
  readonly status: McpServerState
  readonly toolCount: number
  readonly gate: McpGate
  readonly detail?: string
  readonly reportedStatus?: string
  readonly pending?: McpPendingAuthorisation
}

export type McpToolEntry = {
  readonly wireName: string
  readonly serverName: string
  readonly severity: McpSeverity
  readonly gate: McpGate
}

export type McpInventory = {
  readonly plane: McpPlane
  readonly servers: readonly McpServerEntry[]
  readonly tools: readonly McpToolEntry[]
  readonly generation: string
  readonly policyVersion: string
  readonly governanceMode: string
}

export type McpBanner =
  | { readonly kind: "stale"; readonly loaded: boolean; readonly ageMs: number; readonly maxAgeSeconds: number }
  | { readonly kind: "pending" }
  | { readonly kind: "problem"; readonly problem: McpInventoryProblem }
  | { readonly kind: "unreachable" }

const WIRE_SEPARATOR = "__"

const WireServerSchema = z.object({
  serverName: z.string(),
  status: z.string().optional(),
  toolCount: z.number().optional(),
  gateRequirement: z.string().optional(),
  errorMessage: z.string().optional(),
})

const WirePendingSchema = z.object({
  serverName: z.string().optional(),
  credentialMode: z.string().optional(),
  reason: z.string().optional(),
})

const WireInventorySchema = z.object({
  generation: z.number().optional(),
  policyVersion: z.string().optional(),
  governanceMode: z.string().optional(),
  maxAgeSeconds: z.number().optional(),
  ageMs: z.number().optional(),
  stale: z.boolean().optional(),
  loaded: z.boolean().optional(),
  refreshProblem: z.enum(MCP_INVENTORY_PROBLEMS).optional(),
  servers: z.array(z.unknown()),
  tools: z.array(z.unknown()).optional(),
  serversPendingAuthorization: z.array(z.unknown()).optional(),
})

export function mcpStateFromWire(raw: string): McpServerState {
  switch (raw) {
    case "connected":
      return "ready"
    case "needs_authorization":
      return "needs_auth"
    case "disabled":
      return "withheld"
    default:
      return "unavailable"
  }
}

export function mcpGateFromWire(raw: string): McpGate {
  const trimmed = raw.trim()
  return trimmed === "" || trimmed === "none" ? "not_required" : "human"
}

export function mcpIsOffered(state: McpServerState): boolean {
  return state === "ready"
}

export function mcpIsAuthorisable(state: McpServerState): boolean {
  return state === "needs_auth"
}

export function unreachableMcpInventory(): McpInventory {
  return {
    plane: { kind: "unreachable" },
    servers: [],
    tools: [],
    generation: "",
    policyVersion: "",
    governanceMode: "",
  }
}

export function parseMcpInventory(value: unknown): McpInventory {
  const wire = WireInventorySchema.safeParse(value)
  if (!wire.success) return unreachableMcpInventory()

  const servers = statusEntries(wire.data.servers)
  const withPending = applyPending(servers, wire.data.serversPendingAuthorization ?? [])
  const tools = parseTools(wire.data.tools ?? [])

  return {
    plane: planeOf(wire.data),
    servers: withPending,
    tools,
    generation: wire.data.loaded === false || wire.data.generation === undefined ? "" : String(wire.data.generation),
    policyVersion: wire.data.policyVersion?.trim() ?? "",
    governanceMode: wire.data.governanceMode?.trim() ?? "",
  }
}

export function mcpServer(inventory: McpInventory, name: string): McpServerEntry | undefined {
  return inventory.servers.find((server) => server.name === name)
}

export function mcpEffectiveState(inventory: McpInventory, server: McpServerEntry): McpServerState {
  const kind = inventory.plane.kind
  if (kind === "unreachable" || kind === "pending") return "unreachable"
  if (kind === "stale" || kind === "problem") return server.status === "withheld" ? "withheld" : "stale"
  return server.status
}

export function mcpStateOf(inventory: McpInventory, name: string): McpServerState | undefined {
  const server = mcpServer(inventory, name)
  return server ? mcpEffectiveState(inventory, server) : undefined
}

export function mcpToolsForServer(inventory: McpInventory, serverName: string): readonly McpToolEntry[] {
  return inventory.tools.filter((tool) => tool.serverName === serverName)
}

export function mcpUnattributedTools(inventory: McpInventory): readonly McpToolEntry[] {
  const known = new Set(inventory.servers.map((server) => server.name))
  return inventory.tools.filter((tool) => !known.has(tool.serverName))
}

export function mcpToolShortName(tool: Pick<McpToolEntry, "wireName" | "serverName">): string {
  const prefix = `${tool.serverName}${WIRE_SEPARATOR}`
  return tool.wireName.startsWith(prefix) ? tool.wireName.slice(prefix.length) : tool.wireName
}

export function mcpStateCounts(inventory: McpInventory): ReadonlyArray<{ state: McpServerState; count: number }> {
  return MCP_SERVER_STATES.map((state) => ({
    state,
    count: inventory.servers.filter((server) => mcpEffectiveState(inventory, server) === state).length,
  })).filter((entry) => entry.count > 0)
}

export function mcpBanner(inventory: McpInventory): McpBanner | undefined {
  if (inventory.plane.kind === "unreachable") return { kind: "unreachable" }
  if (inventory.plane.kind === "fresh") return undefined
  if (inventory.plane.kind === "pending") return { kind: "pending" }
  if (inventory.plane.kind === "problem") return { kind: "problem", problem: inventory.plane.problem }
  return {
    kind: "stale",
    loaded: inventory.generation !== "",
    ageMs: inventory.plane.ageMs,
    maxAgeSeconds: inventory.plane.maxAgeSeconds,
  }
}

export function formatMcpDuration(millis: number): string {
  const seconds = Math.floor(Math.max(millis, 0) / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  return `${Math.floor(minutes / 60)}h`
}

function planeOf(wire: z.infer<typeof WireInventorySchema>): McpPlane {
  const problem = wire.loaded === false || wire.stale === true ? wire.refreshProblem : undefined
  if (problem) return { kind: "problem", problem }
  if (wire.stale === true) return stalePlane(wire.ageMs, wire.maxAgeSeconds)
  if (wire.loaded === false) return { kind: "pending" }
  return { kind: "fresh" }
}

function stalePlane(ageMs: number | undefined, maxAgeSeconds: number | undefined): McpPlane {
  return { kind: "stale", ageMs: ageMs ?? 0, maxAgeSeconds: maxAgeSeconds ?? 0 }
}

function statusEntries(servers: readonly unknown[]): readonly McpServerEntry[] {
  return servers.flatMap((entry) => {
    const parsed = WireServerSchema.safeParse(entry)
    if (!parsed.success) return []
    const wire = parsed.data
    const name = wire.serverName.trim()
    if (!name) return []
    const reported = wire.status?.trim() ?? ""
    const status = mcpStateFromWire(reported)
    const error = wire.errorMessage?.trim()
    return [
      {
        name,
        status,
        toolCount: wire.toolCount ?? 0,
        gate: mcpGateFromWire(wire.gateRequirement ?? ""),
        detail: status === "unavailable" && error ? error : undefined,
        reportedStatus: status === "unavailable" && !error ? reported : undefined,
      },
    ]
  })
}

function applyPending(servers: readonly McpServerEntry[], pending: readonly unknown[]): readonly McpServerEntry[] {
  const byName = new Map(servers.map((server) => [server.name, server] as const))

  for (const entry of pending) {
    const parsed = WirePendingSchema.safeParse(entry)
    if (!parsed.success) continue
    const name = parsed.data.serverName?.trim() ?? ""
    if (!name) continue

    const existing = byName.get(name)
    byName.set(name, {
      ...(existing ?? { name, toolCount: 0, gate: "not_required" as const }),
      name,
      status: "needs_auth",
      detail: undefined,
      reportedStatus: undefined,
      pending: { credentialMode: parsed.data.credentialMode, reason: parsed.data.reason },
    })
  }

  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))
}

function parseTools(tools: readonly unknown[]): readonly McpToolEntry[] {
  return tools.flatMap((entry) => {
    const parsed = zMcpInventoryTool.safeParse(entry)
    if (!parsed.success) return []
    return [
      {
        wireName: parsed.data.wireName,
        serverName: parsed.data.serverName,
        severity: parsed.data.severity,
        gate: mcpGateFromWire(parsed.data.gateRequirement),
      },
    ]
  })
}
