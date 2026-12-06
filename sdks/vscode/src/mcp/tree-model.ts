import {
  effectiveState,
  findServer,
  inventoryBanner,
  isAuthorisable,
  serverMeasure,
  shortToolName,
  toolsFor,
  unattributedTools,
  type McpGate,
  type McpInventory,
  type McpSeverity,
  type McpState,
  type McpTone,
} from "./inventory"
import { statePresentation } from "./presentation"

export interface McpBannerNode {
  kind: "banner"
  id: string
  text: string
  tone: McpTone
}

export interface McpServerNode {
  kind: "server"
  id: string
  name: string
  state: McpState
  measure: string
  expandable: boolean
  defaultExpanded: boolean
}

export interface McpToolNode {
  kind: "tool"
  id: string
  name: string
  wireName: string
  severity: McpSeverity
  gate: McpGate
}

export interface McpNoteNode {
  kind: "note"
  id: string
  text: string
  tone: McpTone
}

export interface McpActionNode {
  kind: "action"
  id: string
  text: string
  server: string
}

export type McpNode = McpBannerNode | McpServerNode | McpToolNode | McpNoteNode | McpActionNode

const NO_SERVERS_NOTE = "No MCP servers are offered to this workspace."
const UNATTRIBUTED_NOTE = "Tools with no listed server"
const AUTHORISE_ACTION = "Authorise in your browser"

export function rootNodes(inventory: McpInventory): McpNode[] {
  const nodes: McpNode[] = []
  const banner = inventoryBanner(inventory)
  if (banner) nodes.push({ kind: "banner", id: "banner", text: banner.text, tone: banner.tone })

  for (const server of inventory.servers) {
    const state = effectiveState(inventory, server)
    const children = serverChildren(inventory, server.name)
    nodes.push({
      kind: "server",
      id: `server:${server.name}`,
      name: server.name,
      state,
      measure: serverMeasure(server),
      expandable: children.length > 0,
      defaultExpanded: shouldExpand(state),
    })
  }

  if (inventory.servers.length === 0 && inventory.plane.kind === "fresh") {
    nodes.push({ kind: "note", id: "note:empty", text: NO_SERVERS_NOTE, tone: "muted" })
  }

  const orphans = unattributedTools(inventory)
  if (orphans.length > 0) {
    nodes.push({ kind: "note", id: "note:unattributed", text: UNATTRIBUTED_NOTE, tone: "warn" })
    for (const tool of orphans) nodes.push(toolNode("unattributed", tool.wireName, tool.wireName, tool))
  }
  return nodes
}

export function serverChildren(inventory: McpInventory, name: string): McpNode[] {
  const server = findServer(inventory, name)
  if (!server) return []
  const state = effectiveState(inventory, server)
  const nodes: McpNode[] = []

  if (state !== "ready") {
    const presentation = statePresentation(state)
    nodes.push({
      kind: "note",
      id: `note:${name}:state`,
      text: presentation.explanation,
      tone: presentation.tone,
    })
  }
  if (server.detail) {
    nodes.push({ kind: "note", id: `note:${name}:detail`, text: server.detail, tone: "muted" })
  }
  if (isAuthorisable(state)) {
    nodes.push({ kind: "action", id: `action:${name}:authorise`, text: AUTHORISE_ACTION, server: name })
  }

  const tools = toolsFor(inventory, name)
  for (const tool of tools) nodes.push(toolNode(name, tool.wireName, shortToolName(tool), tool))
  return nodes
}

function toolNode(
  owner: string,
  wireName: string,
  name: string,
  tool: { severity: McpSeverity; gate: McpGate },
): McpToolNode {
  return {
    kind: "tool",
    id: `tool:${owner}:${wireName}`,
    name,
    wireName,
    severity: tool.severity,
    gate: tool.gate,
  }
}

function shouldExpand(state: McpState): boolean {
  return state === "needsAuth" || state === "unavailable"
}
