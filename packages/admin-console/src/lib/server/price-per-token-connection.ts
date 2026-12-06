import { eq } from "drizzle-orm"
import { db } from "#db"
import { mcpServerTable } from "#schema"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { marketIntelligenceAmbiguous, marketIntelligenceNotConfigured } from "#lib/server/price-per-token-errors.ts"

export const PRICE_PER_TOKEN_MCP_NAME = "pricepertoken"
export const PRICE_PER_TOKEN_MCP_URL = "https://api.pricepertoken.com/mcp/mcp"
export const PRICE_PER_TOKEN_MCP_HOST = "api.pricepertoken.com"

export function assertPricePerTokenMcpUrl(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url.trim())
  } catch {
    throw validationError("url", "Invalid Price Per Token MCP URL")
  }
  if (parsed.protocol !== "https:") {
    throw validationError("url", "Price Per Token MCP URL must use HTTPS")
  }
  if (parsed.hostname.toLowerCase() !== PRICE_PER_TOKEN_MCP_HOST) {
    throw validationError("url", "Price Per Token MCP URL host is not allowed")
  }
  if (!parsed.pathname.startsWith("/mcp")) {
    throw validationError("url", "Price Per Token MCP URL path is not allowed")
  }
  return PRICE_PER_TOKEN_MCP_URL
}

type ResolvedMcpServer = {
  name: string
  url: string
  enabled: boolean
}

export async function findPricePerTokenMcpServer(
  tenantId: string,
  options?: { requireEnabled?: boolean },
): Promise<ResolvedMcpServer | null> {
  const requireEnabled = options?.requireEnabled ?? true
  const rows = await db()
    .select({
      name: mcpServerTable.name,
      type: mcpServerTable.type,
      url: mcpServerTable.url,
      enabled: mcpServerTable.enabled,
    })
    .from(mcpServerTable)
    .where(eq(mcpServerTable.tenantId, tenantId))

  const matches = rows.filter((entry) => entry.name.trim().toLowerCase() === PRICE_PER_TOKEN_MCP_NAME)
  if (matches.length === 0) return null
  if (matches.length > 1) {
    throw marketIntelligenceAmbiguous()
  }

  const row = matches[0]
  if (requireEnabled && !row.enabled) return null
  if (row.type !== "remote" && row.type !== "sse") return null
  const configuredUrl = (row.url ?? "").trim()
  if (!configuredUrl) return null

  const url = assertPricePerTokenMcpUrl(configuredUrl)
  return { name: row.name, url, enabled: row.enabled }
}

export type PricePerTokenAvailability = {
  available: boolean
  configured: boolean
  enabled: boolean
}

export async function getPricePerTokenAvailability(tenantId: string): Promise<PricePerTokenAvailability> {
  try {
    const rows = await db()
      .select({
        name: mcpServerTable.name,
        type: mcpServerTable.type,
        url: mcpServerTable.url,
        enabled: mcpServerTable.enabled,
      })
      .from(mcpServerTable)
      .where(eq(mcpServerTable.tenantId, tenantId))

    const matches = rows.filter((entry) => entry.name.trim().toLowerCase() === PRICE_PER_TOKEN_MCP_NAME)
    if (matches.length === 0) {
      return { available: false, configured: false, enabled: false }
    }
    if (matches.length > 1) {
      return { available: false, configured: true, enabled: false }
    }

    const row = matches[0]
    const configured = true
    const enabled = row.enabled
    if (row.type !== "remote" && row.type !== "sse") {
      return { available: false, configured, enabled }
    }
    const configuredUrl = (row.url ?? "").trim()
    if (!configuredUrl) {
      return { available: false, configured, enabled }
    }
    try {
      assertPricePerTokenMcpUrl(configuredUrl)
    } catch {
      return { available: false, configured, enabled }
    }
    return { available: enabled, configured, enabled }
  } catch {
    return { available: false, configured: false, enabled: false }
  }
}

export async function resolvePricePerTokenEndpoint(tenantId: string): Promise<{ name: string; url: string }> {
  const configured = await findPricePerTokenMcpServer(tenantId, { requireEnabled: true })
  if (!configured) {
    throw marketIntelligenceNotConfigured()
  }
  return { name: configured.name, url: configured.url }
}
