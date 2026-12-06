import type { McpServerState as WireServerState } from "@ellmgate-ai/sdk"
import { mcpIsOffered, mcpStateFromWire, type McpServerState } from "./inventory"

export type McpQuickRow = {
  readonly name: string
  readonly state: McpServerState
}

export function mcpQuickRows(
  servers: Readonly<Record<string, WireServerState | undefined>> | undefined,
): McpQuickRow[] {
  if (!servers) return []
  return Object.values(servers)
    .flatMap((server) => {
      const name = server?.serverName.trim()
      if (!server || !name) return []
      return [{ name, state: mcpStateFromWire(server.status) }]
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

export function mcpOfferedCount(rows: readonly McpQuickRow[]): number {
  return rows.filter((row) => mcpIsOffered(row.state)).length
}

export function mcpHasIssue(rows: readonly McpQuickRow[]): boolean {
  return rows.some((row) => !mcpIsOffered(row.state) && row.state !== "withheld")
}
