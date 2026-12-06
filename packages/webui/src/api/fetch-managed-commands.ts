import { ManagedCommand } from "@vindcom/platform-core/gateway-api/schemas.gen"
import { fetchGatewayList } from "./gateway-list"

export type ManagedCommandRow = {
  id: string
  name: string
  template: string
  description: string | null
  agent: string | null
  model: string | null
}

export function managedCommandRows(rows: readonly ManagedCommand[]): ManagedCommandRow[] {
  return rows
    .map((row) => ({ ...row, name: row.name.trim() }))
    .filter((row) => row.name.length > 0)
    .sort((a, b) => a.name.localeCompare(b.name))
}

export async function fetchManagedCommands(gatewayUrl: string, fetchImpl: typeof fetch): Promise<ManagedCommandRow[]> {
  return managedCommandRows(
    await fetchGatewayList(gatewayUrl, fetchImpl, "/api/v1/commands", ManagedCommand, "commands"),
  )
}
