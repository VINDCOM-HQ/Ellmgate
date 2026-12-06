import { zMcpInventoryTool } from "@ellmgate-ai/sdk/engine-zod"
import { asRecord, numberField, ownField, stringField, type WireRecord } from "./wire-record"

export type McpTone = "ok" | "warn" | "error" | "muted" | "progress"

export type McpState = "ready" | "needsAuth" | "unavailable" | "stale" | "unreachable"

export type McpSeverity = "read" | "unknown" | "destructive" | "forced"

export type McpGate = "notRequired" | "human"

export const MCP_INVENTORY_PROBLEMS = [
  "sign_in_required",
  "access_refused",
  "persona_unavailable",
  "gateway_unavailable",
] as const

export type McpInventoryProblem = (typeof MCP_INVENTORY_PROBLEMS)[number]

export type McpPlane =
  | { kind: "fresh" }
  | { kind: "pending" }
  | { kind: "stale"; ageMs: number; maxAgeSeconds: number }
  | { kind: "problem"; problem: McpInventoryProblem }
  | { kind: "unreachable" }
  | { kind: "waiting" }
  | { kind: "signedOut" }

export interface McpServer {
  name: string
  status: McpState
  toolCount: number
  gate: McpGate
  detail?: string
}

export interface McpTool {
  wireName: string
  serverName: string
  severity: McpSeverity
  gate: McpGate
}

export interface McpInventory {
  plane: McpPlane
  servers: McpServer[]
  tools: McpTool[]
  generation: string
  policyVersion: string
  governanceMode: string
}

export interface McpMarker {
  text: string
  tone: McpTone
}

const WIRE_SEPARATOR = "__"

const PROBLEM_BANNERS: Readonly<Record<McpInventoryProblem, string>> = {
  sign_in_required: "MCP access refused · sign in again · local tools are unaffected",
  access_refused: "MCP access refused · ask your administrator · local tools are unaffected",
  persona_unavailable:
    "MCP access refused · no agent persona is available to you · ask your administrator · local tools are unaffected",
  gateway_unavailable:
    "MCP status unknown · the gateway could not be reached · refresh to try again · local tools are unaffected",
}

const PROBLEM_SUMMARIES: Readonly<Record<McpInventoryProblem, string>> = {
  sign_in_required: "sign-in required",
  access_refused: "access refused",
  persona_unavailable: "access refused",
  gateway_unavailable: "gateway unavailable",
}

const PENDING_BANNER = "MCP policy not loaded yet · refresh to ask the engine again · local tools are unaffected"
const WAITING_BANNER = "Waiting for the Ellmgate engine to start · local tools are unaffected"
const SIGNED_OUT_BANNER = "Sign in to Ellmgate to see MCP servers · local tools are unaffected"

export function stateLabel(state: McpState): string {
  switch (state) {
    case "ready":
      return "ready"
    case "needsAuth":
      return "needs authorisation"
    case "unavailable":
      return "unavailable"
    case "stale":
      return "policy stale"
    case "unreachable":
      return "status unknown"
  }
}

export function isOffered(state: McpState): boolean {
  return state === "ready"
}

export function isAuthorisable(state: McpState): boolean {
  return state === "needsAuth"
}

function emptyInventory(plane: McpPlane): McpInventory {
  return { plane, servers: [], tools: [], generation: "", policyVersion: "", governanceMode: "" }
}

export function unreachableInventory(): McpInventory {
  return emptyInventory({ kind: "unreachable" })
}

export function waitingInventory(): McpInventory {
  return emptyInventory({ kind: "waiting" })
}

export function signedOutInventory(): McpInventory {
  return emptyInventory({ kind: "signedOut" })
}

export function parseInventory(value: unknown): McpInventory {
  const root = asRecord(value)
  const rawServers = root ? ownField(root, "servers") : undefined
  if (!root || !Array.isArray(rawServers)) return unreachableInventory()

  const servers = new Map<string, McpServer>()
  for (const item of rawServers) {
    const entry = asRecord(item)
    const name = entry ? stringField(entry, "serverName") : ""
    if (!entry || name.length === 0) continue
    servers.set(name, parseServer(name, entry))
  }
  applyPendingAuthorisation(servers, ownField(root, "serversPendingAuthorization"))

  const ordered = [...servers.values()].sort((left, right) => (left.name < right.name ? -1 : 1))
  const tools = parseTools(ownField(root, "tools"))
  return {
    plane: parsePlane(root),
    servers: ordered,
    tools,
    generation: generationOf(root),
    policyVersion: stringField(root, "policyVersion"),
    governanceMode: stringField(root, "governanceMode"),
  }
}

export function findServer(inventory: McpInventory, name: string): McpServer | undefined {
  return inventory.servers.find((server) => server.name === name)
}

export function effectiveState(inventory: McpInventory, server: McpServer): McpState {
  const kind = inventory.plane.kind
  if (kind === "unreachable" || kind === "pending" || kind === "waiting" || kind === "signedOut") return "unreachable"
  if (kind === "fresh") return server.status
  return "stale"
}

export function stateOf(inventory: McpInventory, name: string): McpState | undefined {
  const server = findServer(inventory, name)
  return server ? effectiveState(inventory, server) : undefined
}

export function toolsFor(inventory: McpInventory, serverName: string): McpTool[] {
  return inventory.tools.filter((tool) => tool.serverName === serverName)
}

export function unattributedTools(inventory: McpInventory): McpTool[] {
  const known = new Set(inventory.servers.map((server) => server.name))
  return inventory.tools.filter((tool) => !known.has(tool.serverName))
}

export function shortToolName(tool: McpTool): string {
  const prefix = `${tool.serverName}${WIRE_SEPARATOR}`
  return tool.wireName.startsWith(prefix) ? tool.wireName.slice(prefix.length) : tool.wireName
}

export function serverMeasure(server: McpServer): string {
  const tools = server.toolCount === 0 ? "no tools" : server.toolCount === 1 ? "1 tool" : `${server.toolCount} tools`
  return server.gate === "human" ? `${tools} · human gate` : tools
}

export function inventoryBanner(inventory: McpInventory): McpMarker | undefined {
  if (inventory.plane.kind === "fresh") return undefined
  if (inventory.plane.kind === "pending") return { text: PENDING_BANNER, tone: "warn" }
  if (inventory.plane.kind === "waiting") return { text: WAITING_BANNER, tone: "progress" }
  if (inventory.plane.kind === "signedOut") return { text: SIGNED_OUT_BANNER, tone: "warn" }
  if (inventory.plane.kind === "problem") return { text: PROBLEM_BANNERS[inventory.plane.problem], tone: "error" }
  if (inventory.plane.kind === "unreachable") {
    return {
      text: "MCP status unknown · the engine has not answered · local tools are unaffected",
      tone: "error",
    }
  }
  const age =
    inventory.generation.length === 0
      ? "never loaded"
      : `${formatDurationMs(inventory.plane.ageMs)} old, ceiling ${formatDurationMs(inventory.plane.maxAgeSeconds * 1000)}`
  return {
    text: `MCP policy stale · ${age} · MCP calls are refused · local tools are unaffected`,
    tone: "error",
  }
}

export function inventoryCounts(inventory: McpInventory): Map<string, number> {
  const counts = new Map<string, number>()
  for (const server of inventory.servers) {
    const label = stateLabel(effectiveState(inventory, server))
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  return new Map([...counts.entries()].sort((left, right) => (left[0] < right[0] ? -1 : 1)))
}

export function inventorySummary(inventory: McpInventory): string {
  if (inventory.servers.length === 0) {
    if (inventory.plane.kind === "problem") return PROBLEM_SUMMARIES[inventory.plane.problem]
    if (inventory.plane.kind === "pending") return "policy not loaded yet"
    if (inventory.plane.kind === "waiting") return "waiting for the engine"
    if (inventory.plane.kind === "signedOut") return "sign-in required"
    return inventory.plane.kind === "unreachable" ? stateLabel("unreachable") : "no servers"
  }
  return [...inventoryCounts(inventory).entries()].map(([label, count]) => `${count} ${label}`).join(" · ")
}

export function inventoryStation(inventory: McpInventory): McpMarker | undefined {
  if (inventory.plane.kind === "pending") return undefined
  if (inventory.plane.kind !== "fresh") return inventoryBanner(inventory)
  const unavailable = countOf(inventory, "unavailable")
  if (unavailable > 0) return { text: `MCP: ${unavailable} unavailable`, tone: "error" }
  const pending = countOf(inventory, "needsAuth")
  if (pending > 0) return { text: `MCP: ${pending} awaiting authorisation`, tone: "warn" }
  return undefined
}

function countOf(inventory: McpInventory, state: McpState): number {
  return inventory.servers.filter((server) => effectiveState(inventory, server) === state).length
}

function generationOf(root: WireRecord): string {
  const field = ownField(root, "generation")
  return typeof field === "number" && Number.isInteger(field) && field > 0 ? String(field) : ""
}

function parseServer(name: string, entry: WireRecord): McpServer {
  const raw = stringField(entry, "status")
  const status = stateFromWire(raw)
  return {
    name,
    status,
    toolCount: numberField(entry, "toolCount"),
    gate: gateFromWire(stringField(entry, "gateRequirement")),
    detail: status === "unavailable" ? unavailableDetail(entry, raw) : undefined,
  }
}

function unavailableDetail(entry: WireRecord, raw: string): string {
  const error = stringField(entry, "errorMessage")
  if (error.length > 0) return error
  if (raw === "disabled") return "turned off on this device"
  return raw.length > 0 ? `the engine reported status "${raw}"` : "the engine reported no status"
}

function applyPendingAuthorisation(servers: Map<string, McpServer>, raw: unknown): void {
  if (!Array.isArray(raw)) return
  for (const item of raw) {
    const pending = asRecord(item)
    if (!pending) continue
    const name = stringField(pending, "serverName")
    if (name.length === 0) continue
    const existing = servers.get(name)
    servers.set(name, {
      name,
      status: "needsAuth",
      toolCount: existing?.toolCount ?? 0,
      gate: existing?.gate ?? "notRequired",
      detail: pendingDetail(pending),
    })
  }
}

function pendingDetail(pending: WireRecord): string | undefined {
  const parts = ["credentialMode", "reason"].map((key) => stringField(pending, key)).filter((part) => part.length > 0)
  return parts.length === 0 ? undefined : parts.join(" · ")
}

function parseTools(raw: unknown): McpTool[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((entry) => {
    const parsed = zMcpInventoryTool.safeParse(entry)
    if (!parsed.success) return []
    const tool = parsed.data
    return [
      {
        wireName: tool.wireName,
        serverName: tool.serverName,
        severity: tool.severity,
        gate: gateFromWire(tool.gateRequirement),
      },
    ]
  })
}

function parsePlane(root: WireRecord): McpPlane {
  const stale = ownField(root, "stale") === true
  const notLoaded = ownField(root, "loaded") === false
  const problem = stale || notLoaded ? problemOf(ownField(root, "refreshProblem")) : undefined
  if (problem) return { kind: "problem", problem }
  if (stale)
    return { kind: "stale", ageMs: numberField(root, "ageMs"), maxAgeSeconds: numberField(root, "maxAgeSeconds") }
  if (notLoaded) return { kind: "pending" }
  return { kind: "fresh" }
}

function problemOf(raw: unknown): McpInventoryProblem | undefined {
  return MCP_INVENTORY_PROBLEMS.find((problem) => problem === raw)
}

function stateFromWire(raw: string): McpState {
  if (raw === "connected") return "ready"
  if (raw === "needs_authorization") return "needsAuth"
  return "unavailable"
}

function gateFromWire(raw: string): McpGate {
  const trimmed = raw.trim()
  return trimmed.length === 0 || trimmed === "none" ? "notRequired" : "human"
}

function formatDurationMs(millis: number): string {
  const seconds = Math.floor(millis / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  return `${Math.floor(minutes / 60)}h`
}
