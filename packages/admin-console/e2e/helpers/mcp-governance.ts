import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { parse } from "dotenv"
import postgres, { type Sql } from "postgres"
import type { APIRequestContext } from "@playwright/test"
import {
  mcpCatalogueHash,
  normaliseMcpToolList,
  planMcpToolIngest,
  type McpExistingToolRow,
  type McpNormalisedTool,
} from "#lib/server/mcp-discovery-ingest.ts"
import { CSRF_COOKIE, SESSION_COOKIE } from "./cookie-names"

const PACKAGE_ROOT = join(import.meta.dirname, "..", "..")
const DOTENV_PRECEDENCE = [".env", ".env.local", ".env.development", ".env.development.local"] as const
const DISPOSABLE_DATABASE_NAME = /test/i

export const DISPOSABLE_DATABASE_HINT =
  "Point the admin console at a scratch database first: bun --cwd packages/admin-console run test:e2e:scratch -- e2e/mcp-governance.e2e.ts"

function dotenvHydrationDisabled(): boolean {
  const value = process.env.ADMIN_CONSOLE_DOTENV_DISABLED?.trim().toLowerCase()
  return value === "1" || value === "true"
}

export function resolveConsoleDatabaseUrl(): string | undefined {
  if (dotenvHydrationDisabled()) return process.env.DATABASE_URL
  let fromFile: string | undefined
  for (const name of DOTENV_PRECEDENCE) {
    const path = join(PACKAGE_ROOT, name)
    if (!existsSync(path)) continue
    const parsed = parse(readFileSync(path, "utf-8"))
    if (parsed.DATABASE_URL !== undefined) fromFile = parsed.DATABASE_URL
  }
  return fromFile ?? process.env.DATABASE_URL
}

export function consoleDatabaseName(): string | undefined {
  const url = resolveConsoleDatabaseUrl()
  if (!url) return undefined
  try {
    return new URL(url).pathname.replace(/^\//, "") || undefined
  } catch {
    return undefined
  }
}

export function usesDisposableDatabase(): boolean {
  const name = consoleDatabaseName()
  return name !== undefined && DISPOSABLE_DATABASE_NAME.test(name)
}

export function openDisposableDatabase(): Sql {
  const url = resolveConsoleDatabaseUrl()
  const name = consoleDatabaseName()
  if (!url || !name || !DISPOSABLE_DATABASE_NAME.test(name)) {
    throw new Error(`Refusing to write to "${name ?? "an unresolved database"}". ${DISPOSABLE_DATABASE_HINT}`)
  }
  return postgres(url, { max: 2, onnotice: () => {} })
}

export interface AdminSession {
  readonly sessionId: string
  readonly csrfToken: string
  readonly cookieHeader: string
  readonly headers: Record<string, string>
}

function csrfTokenFrom(setCookies: readonly string[]): string | null {
  for (const header of setCookies) {
    const match = new RegExp(`^${CSRF_COOKIE}=([^;]+)`).exec(header)
    if (match?.[1]) return decodeURIComponent(match[1])
  }
  return null
}

function consoleOrigin(): string {
  const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT ?? "5000"}`
  return new URL(baseURL).origin
}

export async function mintAdminSession(request: APIRequestContext): Promise<AdminSession> {
  const sessionId = process.env.E2E_ADMIN_SESSION?.trim()
  if (!sessionId) throw new Error("E2E_ADMIN_SESSION is not set; the global setup signs in the local administrator")
  const cookieHeader = `${SESSION_COOKIE}=${sessionId}`
  const page = await request.get("/", { headers: { cookie: cookieHeader }, maxRedirects: 0 })
  const setCookies = page
    .headersArray()
    .filter((header) => header.name.toLowerCase() === "set-cookie")
    .map((header) => header.value)
  const csrfToken = csrfTokenFrom(setCookies)
  if (!csrfToken) throw new Error(`the console issued no CSRF token for the admin session (status ${page.status()})`)
  return {
    sessionId,
    csrfToken,
    cookieHeader,
    headers: {
      cookie: cookieHeader,
      "x-csrf-token": csrfToken,
      "content-type": "application/json",
      origin: consoleOrigin(),
    },
  }
}

export interface CatalogueIngestResult {
  readonly catalogueVersion: number
  readonly catalogueHash: string
  readonly added: readonly string[]
  readonly definitionDrift: readonly string[]
  readonly descriptionDrift: readonly string[]
  readonly tools: readonly McpNormalisedTool[]
}

async function existingToolRows(sql: Sql, tenantId: string, serverId: string): Promise<McpExistingToolRow[]> {
  const rows = await sql<
    {
      id: string
      tool_name: string
      definition_hash: string
      description_hash: string
      approved_definition_hash: string | null
      approval_state: string
      removed_at: Date | null
    }[]
  >`SELECT id, tool_name, definition_hash, description_hash, approved_definition_hash, approval_state, removed_at
      FROM mcp_tool WHERE tenant_id = ${tenantId} AND mcp_server_id = ${serverId}`
  return rows.map((row) => ({
    id: row.id,
    toolName: row.tool_name,
    definitionHash: row.definition_hash,
    descriptionHash: row.description_hash,
    approvedDefinitionHash: row.approved_definition_hash,
    approvalState: row.approval_state as McpExistingToolRow["approvalState"],
    removedAt: row.removed_at,
  }))
}

export async function ingestDiscoveredCatalogue(
  sql: Sql,
  input: { tenantId: string; serverId: string; slug: string; tools: readonly unknown[] },
): Promise<CatalogueIngestResult> {
  const { tools: discovered, rejected } = await normaliseMcpToolList({ slug: input.slug, tools: input.tools })
  if (rejected.length > 0) {
    throw new Error(`the mock catalogue was rejected by the console normaliser: ${JSON.stringify(rejected)}`)
  }

  const existing = await existingToolRows(sql, input.tenantId, input.serverId)
  const now = new Date()
  const plan = planMcpToolIngest({ discovered, existing, authoritative: true, now })
  const catalogueHash = await mcpCatalogueHash(discovered)

  const [priorDiscovery] = await sql<{ catalogue_version: number; catalogue_hash: string | null }[]>`
    SELECT catalogue_version, catalogue_hash FROM mcp_server_discovery
      WHERE tenant_id = ${input.tenantId} AND mcp_server_id = ${input.serverId}`
  const catalogueVersion =
    priorDiscovery === undefined
      ? 1
      : priorDiscovery.catalogue_hash === catalogueHash
        ? priorDiscovery.catalogue_version
        : priorDiscovery.catalogue_version + 1

  for (const insert of plan.inserts) {
    await sql`INSERT INTO mcp_tool ${sql({
      tenant_id: input.tenantId,
      mcp_server_id: input.serverId,
      capability_type: "tool",
      tool_name: insert.toolName,
      wire_name: insert.wireName,
      title: insert.title,
      description_raw: insert.descriptionRaw,
      description_sanitised: insert.descriptionSanitised,
      input_schema: sql.json(insert.inputSchema),
      output_schema: insert.outputSchema === null ? null : sql.json(insert.outputSchema),
      read_only_hint: insert.readOnlyHint,
      destructive_hint: insert.destructiveHint,
      idempotent_hint: insert.idempotentHint,
      open_world_hint: insert.openWorldHint,
      requires_user_interaction: insert.requiresUserInteraction,
      annotations_raw: sql.json(insert.annotationsRaw),
      definition_hash: insert.definitionHash,
      description_hash: insert.descriptionHash,
      approved_definition_hash: null,
      approval_state: insert.approvalState,
      discovery_source: insert.discoverySource,
      first_seen_at: insert.firstSeenAt,
      last_seen_at: insert.lastSeenAt,
      first_seen_catalogue_version: catalogueVersion,
    })}`
  }

  for (const update of plan.updates) {
    await sql`UPDATE mcp_tool SET ${sql({
      wire_name: update.wireName,
      title: update.title,
      description_raw: update.descriptionRaw,
      description_sanitised: update.descriptionSanitised,
      input_schema: sql.json(update.inputSchema),
      output_schema: update.outputSchema === null ? null : sql.json(update.outputSchema),
      read_only_hint: update.readOnlyHint,
      destructive_hint: update.destructiveHint,
      idempotent_hint: update.idempotentHint,
      open_world_hint: update.openWorldHint,
      requires_user_interaction: update.requiresUserInteraction,
      annotations_raw: sql.json(update.annotationsRaw),
      definition_hash: update.definitionHash,
      description_hash: update.descriptionHash,
      previous_definition_hash: update.previousDefinitionHash,
      drift_detected_at: update.driftDetectedAt,
      drift_kind: update.driftKind,
      approval_state: update.approvalState,
      discovery_source: update.discoverySource,
      removed_at: null,
      last_seen_at: update.lastSeenAt,
    })} WHERE id = ${update.id} AND tenant_id = ${input.tenantId}`
  }

  if (plan.removals.length > 0) {
    await sql`UPDATE mcp_tool SET removed_at = ${plan.removals[0]!.removedAt}
        WHERE tenant_id = ${input.tenantId} AND id IN ${sql(plan.removals.map((removal) => removal.id))}`
  }

  await sql`INSERT INTO mcp_server_discovery ${sql({
    tenant_id: input.tenantId,
    mcp_server_id: input.serverId,
    server_name: "mock-mcp-server",
    discovery_status: "synced",
    discovery_credential_mode: "none",
    catalogue_hash: catalogueHash,
    catalogue_version: catalogueVersion,
    tool_count: discovered.length,
    last_synced_at: now,
    last_attempted_at: now,
  })}
    ON CONFLICT (tenant_id, mcp_server_id) DO UPDATE SET
      discovery_status = EXCLUDED.discovery_status,
      catalogue_hash = EXCLUDED.catalogue_hash,
      catalogue_version = EXCLUDED.catalogue_version,
      tool_count = EXCLUDED.tool_count,
      last_synced_at = EXCLUDED.last_synced_at,
      last_attempted_at = EXCLUDED.last_attempted_at`

  return {
    catalogueVersion,
    catalogueHash,
    added: plan.added,
    definitionDrift: plan.definitionDrift,
    descriptionDrift: plan.descriptionDrift,
    tools: discovered,
  }
}

export async function toolIdsByName(
  sql: Sql,
  tenantId: string,
  serverId: string,
): Promise<Record<string, { id: string; definitionHash: string; approvalState: string }>> {
  const rows = await sql<
    { id: string; tool_name: string; definition_hash: string; approval_state: string }[]
  >`SELECT id, tool_name, definition_hash, approval_state FROM mcp_tool
      WHERE tenant_id = ${tenantId} AND mcp_server_id = ${serverId}`
  return Object.fromEntries(
    rows.map((row) => [
      row.tool_name,
      { id: row.id, definitionHash: row.definition_hash, approvalState: row.approval_state },
    ]),
  )
}

export async function resolveUserId(sql: Sql, tenantId: string): Promise<string> {
  const [row] = await sql<
    { id: string }[]
  >`SELECT id FROM "user" WHERE tenant_id = ${tenantId} ORDER BY created_at LIMIT 1`
  if (!row) throw new Error("the fixture session did not provision a user row")
  return row.id
}

export async function deleteMcpServer(sql: Sql, serverId: string): Promise<void> {
  await sql`DELETE FROM mcp_server WHERE id = ${serverId}`
}
