import type { declarativePluginTable } from "#schema"
import type { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"
import { PluginManifest } from "@vindcom/platform-core/plugins/declarative/schema"
import { logger } from "#lib/server/server-logger.ts"

type DeclarativePluginRow = Pick<
  typeof declarativePluginTable.$inferSelect,
  "enabled" | "manifest" | "allowedHosts" | "name"
>

export type AgentDeclarativePlugin = ManagedConfigV2.Body["declarativePlugins"][number]

function deliverable(row: DeclarativePluginRow): AgentDeclarativePlugin[] {
  const manifest = PluginManifest.safeParse(row.manifest)
  if (!manifest.success) {
    logger.warn("stored declarative plugin manifest is not valid; the plugin is not delivered", { plugin: row.name })
    return []
  }
  return [{ manifest: manifest.data, secrets: {}, allowedHosts: [...(row.allowedHosts ?? [])] }]
}

export function toAgentDeclarativePlugins(rows: readonly DeclarativePluginRow[]): AgentDeclarativePlugin[] {
  return rows.filter((row) => row.enabled).flatMap(deliverable)
}
