import { z } from "zod"
import { dataOf } from "@vindcom/platform-core/gateway-api/envelope"
import { McpInventoryPayload } from "@vindcom/platform-core/gateway-api/schemas.gen"
import { errorCodeOf } from "@vindcom/platform-core/http/error-body"
import { enrolledDeviceRequired } from "@/utils/device-refusal"
import { isSessionExpiryCode, SessionExpiredError } from "@/utils/session-expiry"

export type McpServerAuthorisation = "ready" | "needs_auth"

export type McpServerListItem = Readonly<{
  name: string
  authorisation: McpServerAuthorisation
  toolCount: number
}>

const INVENTORY_TIMEOUT_MS = 60_000

export const INVENTORY_UNAVAILABLE = "MCP servers could not be loaded."

export const INVENTORY_DEVICE_ONLY = "MCP servers are available in the desktop and terminal apps on an enrolled device."

export type McpInventoryFailure = "unavailable" | "device_only"

export class McpInventoryError extends Error {
  constructor(public readonly failure: McpInventoryFailure) {
    super(failure === "device_only" ? INVENTORY_DEVICE_ONLY : INVENTORY_UNAVAILABLE)
    this.name = "McpInventoryError"
  }
}

function named<T extends { serverName: string }>(rows: readonly T[]): Array<T & { name: string }> {
  return rows.flatMap((row) => {
    const name = row.serverName.trim()
    return name ? [{ ...row, name }] : []
  })
}

export function mcpServerRows(payload: McpInventoryPayload): McpServerListItem[] {
  const ready = new Map<string, McpServerListItem>(
    named(payload.servers).map((row) => [
      row.name,
      { name: row.name, authorisation: "ready", toolCount: row.toolCount },
    ]),
  )
  const pending = named(payload.serversPendingAuthorization).map((row): [string, McpServerListItem] => [
    row.name,
    { name: row.name, authorisation: "needs_auth", toolCount: ready.get(row.name)?.toolCount ?? 0 },
  ])
  const byName = new Map<string, McpServerListItem>([...ready, ...pending])
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))
}

export function parseMcpInventoryRows(value: unknown): McpServerListItem[] | null {
  const payload = McpInventoryPayload.safeParse(value)
  return payload.success ? mcpServerRows(payload.data) : null
}

export async function fetchMcpServers(gatewayUrl: string, fetchImpl: typeof fetch): Promise<McpServerListItem[]> {
  const base = gatewayUrl.replace(/\/+$/, "")
  const res = await fetchImpl(`${base}/api/v1/mcp-inventory`, {
    method: "GET",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(INVENTORY_TIMEOUT_MS),
  })

  const body: unknown = await res.json().catch(() => undefined)
  if (!res.ok) {
    const code = errorCodeOf(body, res.headers.get("x-ellmgate-error-code"))
    if (code !== null && isSessionExpiryCode(code)) throw new SessionExpiredError(code)
    if (enrolledDeviceRequired(res)) throw new McpInventoryError("device_only")
    throw new McpInventoryError("unavailable")
  }

  const reply = dataOf(z.unknown()).safeParse(body)
  const rows = reply.success ? parseMcpInventoryRows(reply.data.data) : null
  if (rows === null) throw new McpInventoryError("unavailable")
  return rows
}

export async function loadMcpInventoryForComposer(
  gatewayUrl: string,
  fetchImpl: typeof fetch,
): Promise<{ servers: McpServerListItem[]; error: string | undefined }> {
  try {
    return { servers: await fetchMcpServers(gatewayUrl, fetchImpl), error: undefined }
  } catch (error) {
    if (error instanceof SessionExpiredError) throw error
    const deviceOnly = error instanceof McpInventoryError && error.failure === "device_only"
    return { servers: [], error: deviceOnly ? INVENTORY_DEVICE_ONLY : INVENTORY_UNAVAILABLE }
  }
}
