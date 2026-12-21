import postgres from "postgres"
import { postgresTlsOptions } from "@vindcom/admin-console-core/postgres-tls"
import type { Sql as PostgresSql } from "postgres"

export type Sql = PostgresSql

export type StdioPreflightRow = {
  id: string
  tenantId: string
  tenantName: string
  name: string
  originalName: string | null
  type: string
  originalType: string | null
  enabled: boolean
  url: string | null
  command: string[]
  args: string[]
  createdAt: string
  archived: boolean
}

const HEADING = "Ellmgate MCP stdio decommission — pre-flight report"

const CONSEQUENCES = [
  "Every server listed below is archived by migration 0160_mcp_server_stdio_decommission:",
  "  - it is renamed to free its original name for a replacement remote server",
  "  - its original name and original type are preserved so you can recover both",
  "  - it is disabled and its approval state becomes 'archived'",
  "  - it is never deleted, and no row is removed by this migration",
  "  - it stops appearing in the agent configuration bundle, so its tools disappear from every client",
]

function describeCommand(row: StdioPreflightRow): string {
  const parts = [...row.command, ...row.args].filter((part) => part.length > 0)
  return parts.length > 0 ? parts.join(" ") : "(no command recorded)"
}

function describeRow(row: StdioPreflightRow): string {
  const displayName = row.originalName ?? row.name
  const state = row.archived ? "already archived" : "will be archived"
  const lines = [
    `  - ${displayName}  [${state}]`,
    `      id           ${row.id}`,
    `      current name ${row.name}`,
    `      type         ${row.originalType ?? row.type}`,
    `      enabled      ${row.enabled ? "yes" : "no"}`,
    `      endpoint     ${row.url ?? "(none — stdio servers have no URL)"}`,
    `      command      ${describeCommand(row)}`,
    `      created      ${row.createdAt}`,
  ]
  return lines.join("\n")
}

export function formatStdioPreflightReport(rows: StdioPreflightRow[]): string {
  if (rows.length === 0) {
    return [
      HEADING,
      "",
      "No stdio (type = 'local') MCP servers were found.",
      "Nothing will be archived and nothing will change when you upgrade.",
      "",
    ].join("\n")
  }

  const byTenant = new Map<string, { tenantName: string; rows: StdioPreflightRow[] }>()
  for (const row of rows) {
    const existing = byTenant.get(row.tenantId)
    if (existing) {
      byTenant.set(row.tenantId, { tenantName: existing.tenantName, rows: [...existing.rows, row] })
      continue
    }
    byTenant.set(row.tenantId, { tenantName: row.tenantName, rows: [row] })
  }

  const tenantSections = [...byTenant.entries()]
    .sort(([, left], [, right]) => left.tenantName.localeCompare(right.tenantName))
    .map(([tenantId, group]) => {
      const ordered = [...group.rows].sort((left, right) =>
        (left.originalName ?? left.name).localeCompare(right.originalName ?? right.name),
      )
      return [
        `Tenant ${group.tenantName} (${tenantId}) — ${ordered.length} stdio server(s)`,
        ...ordered.map(describeRow),
      ].join("\n")
    })

  return [
    HEADING,
    "",
    `${rows.length} stdio MCP server(s) found across ${byTenant.size} tenant record(s).`,
    "",
    ...CONSEQUENCES,
    "",
    ...tenantSections,
    "",
    "Rollback: migrations/rollback/0160_mcp_server_stdio_decommission.down.sql restores the original name and type.",
    "",
  ].join("\n")
}

async function hasColumn(sql: Sql, table: string, column: string): Promise<boolean> {
  const rows = await sql`
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ${table} AND column_name = ${column}
    LIMIT 1
  `
  return rows.length > 0
}

function toRow(record: Record<string, unknown>, archived: boolean): StdioPreflightRow {
  const command = Array.isArray(record.command) ? (record.command as string[]) : []
  const args = Array.isArray(record.args) ? (record.args as string[]) : []
  const createdAt = record.created_at instanceof Date ? record.created_at.toISOString() : String(record.created_at)
  return {
    id: String(record.id),
    tenantId: String(record.tenant_id),
    tenantName: String(record.tenant_name ?? "(unknown tenant)"),
    name: String(record.name),
    originalName: record.original_name == null ? null : String(record.original_name),
    type: String(record.type),
    originalType: record.original_type == null ? null : String(record.original_type),
    enabled: record.enabled === true,
    url: record.url == null ? null : String(record.url),
    command,
    args,
    createdAt,
    archived,
  }
}

export async function collectStdioPreflightRows(sql: Sql): Promise<StdioPreflightRow[]> {
  const decommissioned = await hasColumn(sql, "mcp_server", "original_type")

  if (!decommissioned) {
    const rows = await sql`
      SELECT s."id", s."tenant_id", t."name" AS tenant_name, s."name", NULL AS original_name,
             s."type", NULL AS original_type, s."enabled", s."url", s."command", s."args", s."created_at"
      FROM "mcp_server" s
      JOIN "tenant" t ON t."id" = s."tenant_id"
      WHERE s."type" <> 'remote' AND s."type" <> 'sse'
      ORDER BY t."name", s."name"
    `
    return rows.map((record) => toRow(record as Record<string, unknown>, false))
  }

  const rows = await sql`
    SELECT s."id", s."tenant_id", t."name" AS tenant_name, s."name", s."original_name",
           s."type", s."original_type", s."enabled", s."url", s."command", s."args", s."created_at"
    FROM "mcp_server" s
    JOIN "tenant" t ON t."id" = s."tenant_id"
    WHERE (s."type" <> 'remote' AND s."type" <> 'sse') OR s."original_type" = 'local'
    ORDER BY t."name", s."name"
  `
  return rows.map((record) => {
    const raw = record as Record<string, unknown>
    return toRow(raw, raw.original_type === "local")
  })
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL
  if (!databaseUrl) {
    console.error("DATABASE_URL is not configured")
    process.exit(2)
  }

  const sql = postgres(databaseUrl, { max: 1, ...postgresTlsOptions(databaseUrl) })
  try {
    const rows = await collectStdioPreflightRows(sql)
    if (process.argv.includes("--json")) {
      console.log(JSON.stringify({ count: rows.length, servers: rows }, null, 2))
    } else {
      console.log(formatStdioPreflightReport(rows))
    }
    if (rows.length > 0 && process.argv.includes("--fail-on-findings")) {
      process.exit(1)
    }
  } catch (error) {
    console.error("MCP stdio pre-flight report failed:", error instanceof Error ? error.message : String(error))
    process.exit(2)
  } finally {
    await sql.end()
  }
}

if (import.meta.main) {
  await main()
}
