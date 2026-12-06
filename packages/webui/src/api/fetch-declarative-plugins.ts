import { DeclarativePluginSummary } from "@vindcom/platform-core/gateway-api/schemas.gen"
import { fetchGatewayList, GatewayListError } from "./gateway-list"

export type DeclarativePluginToolItem = {
  name: string
  description?: string
}

export type DeclarativePluginListItem = {
  id: string
  name: string
  description?: string
  enabled: boolean
  tools: DeclarativePluginToolItem[]
}

function trimmedText(value: string | null): string | undefined {
  const trimmed = value?.trim() ?? ""
  return trimmed.length > 0 ? trimmed : undefined
}

function toolItems(summary: DeclarativePluginSummary): DeclarativePluginToolItem[] {
  return summary.tools.flatMap((tool) => {
    const name = tool.name.trim()
    if (!name) return []
    const description = trimmedText(tool.description)
    return [description === undefined ? { name } : { name, description }]
  })
}

export function declarativePluginItems(rows: readonly DeclarativePluginSummary[]): DeclarativePluginListItem[] {
  return rows
    .filter((row) => row.enabled && row.name.trim().length > 0)
    .map((row) => {
      const description = trimmedText(row.description)
      const base = { id: row.id, name: row.name.trim(), enabled: true, tools: toolItems(row) }
      return description === undefined ? base : { ...base, description }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

export async function fetchDeclarativePlugins(
  gatewayUrl: string,
  fetchImpl: typeof fetch,
): Promise<DeclarativePluginListItem[]> {
  try {
    const rows = await fetchGatewayList(
      gatewayUrl,
      fetchImpl,
      "/api/v1/declarative-plugins",
      DeclarativePluginSummary,
      "declarative-plugins",
    )
    return declarativePluginItems(rows)
  } catch (error) {
    if (error instanceof GatewayListError && error.status === 403 && error.code === "enrolled_device_required") {
      return []
    }
    throw error
  }
}
