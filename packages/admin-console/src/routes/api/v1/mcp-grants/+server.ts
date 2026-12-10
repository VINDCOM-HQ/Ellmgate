import { z } from "zod"
import { and, eq, inArray, isNull, type SQL } from "drizzle-orm"
import { db, withTenantDbTransaction } from "#db"
import {
  MCP_GRANT_POLICY_VERSION,
  agentPersonaTable,
  departmentTable,
  integrationAccessKeyTable,
  mcpServerDiscoveryTable,
  mcpServerGrantTable,
  mcpServerTable,
  mcpToolGrantTable,
  mcpToolTable,
  mcpPrincipalTypes,
  roleTable,
  userTable,
} from "#schema"
import type { McpPrincipalType } from "#schema"
import { requireRole, validateCsrf } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { parseBody, parseInput, handleError, ApiError } from "#lib/server/api-utils.ts"
import { paginate, pageResponse } from "#lib/server/paginate.ts"
import { Page } from "@vindcom/platform-core/http/page"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import type { AnyPgColumn } from "drizzle-orm/pg-core"
import type { RequestHandler } from "./$types"

const NO_STORE = { "Cache-Control": "no-store" }
const UNPINNED_CATALOGUE_HASH = "0".repeat(64)
const CATALOGUE_HASH_PATTERN = /^[a-f0-9]{64}$/
const MAX_TOOL_GRANTS = 512

type ServerGrantView = { readonly effect: string; readonly pinnedCatalogueVersion: number } | null | undefined
type ToolGrantView = { readonly mcpToolId: string; readonly effect: string }

function grantSetView(serverGrant: ServerGrantView, toolGrants: readonly ToolGrantView[]) {
  return {
    serverEffect: serverGrant?.effect ?? "inherit",
    pinnedCatalogueVersion: serverGrant?.pinnedCatalogueVersion ?? null,
    toolGrants: toolGrants.map((grant) => `${grant.mcpToolId}:${grant.effect}`).sort(),
  }
}

const principalRefSchema = z.discriminatedUnion("principalType", [
  z.strictObject({ principalType: z.literal("tenant_default") }),
  z.strictObject({ principalType: z.literal("user"), principalId: z.uuid() }),
  z.strictObject({ principalType: z.literal("role"), principalId: z.uuid() }),
  z.strictObject({ principalType: z.literal("department"), principalId: z.uuid() }),
  z.strictObject({ principalType: z.literal("agent_persona"), principalId: z.uuid() }),
  z.strictObject({ principalType: z.literal("integration_access_key"), principalId: z.uuid() }),
])

const grantSetSchema = z
  .strictObject({
    principal: principalRefSchema,
    mcpServerId: z.uuid(),
    serverEffect: z.enum(["allow", "deny", "inherit"]),
    pinnedCatalogueVersion: z.number().int().nonnegative(),
    toolGrants: z
      .array(z.strictObject({ mcpToolId: z.uuid(), effect: z.enum(["allow", "deny"]) }))
      .max(MAX_TOOL_GRANTS)
      .default([]),
    reason: z.string().max(512).optional(),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>()
    for (const entry of value.toolGrants) {
      if (seen.has(entry.mcpToolId)) {
        ctx.addIssue({ code: "custom", path: ["toolGrants"], message: "each tool may appear at most once" })
        return
      }
      seen.add(entry.mcpToolId)
    }
  })

const listFilterSchema = z.strictObject({
  kind: z.enum(["server", "tool"]),
  mcpServerId: z.uuid().optional(),
  principalType: z.enum(mcpPrincipalTypes).optional(),
  principalId: z.uuid().optional(),
  ...Page.queryShape({ defaultLimit: 200, maxLimit: 500 }),
})

const PRINCIPAL_TABLES = {
  user: userTable,
  role: roleTable,
  department: departmentTable,
  agent_persona: agentPersonaTable,
  integration_access_key: integrationAccessKeyTable,
} as const

type ResolvedPrincipal = {
  readonly principalType: McpPrincipalType
  readonly principalUserId: string | null
  readonly principalRoleId: string | null
  readonly principalDepartmentId: string | null
  readonly principalAgentPersonaId: string | null
  readonly principalIntegrationAccessKeyId: string | null
}

function principalColumns(principalType: McpPrincipalType, principalId: string | null): ResolvedPrincipal {
  return {
    principalType,
    principalUserId: principalType === "user" ? principalId : null,
    principalRoleId: principalType === "role" ? principalId : null,
    principalDepartmentId: principalType === "department" ? principalId : null,
    principalAgentPersonaId: principalType === "agent_persona" ? principalId : null,
    principalIntegrationAccessKeyId: principalType === "integration_access_key" ? principalId : null,
  }
}

type PrincipalColumnTable = typeof mcpServerGrantTable | typeof mcpToolGrantTable

function columnMatches(column: AnyPgColumn, value: string | null): SQL {
  return value === null ? isNull(column) : eq(column, value)
}

function samePrincipal(table: PrincipalColumnTable, principal: ResolvedPrincipal): SQL | undefined {
  return and(
    eq(table.principalType, principal.principalType),
    columnMatches(table.principalUserId, principal.principalUserId),
    columnMatches(table.principalRoleId, principal.principalRoleId),
    columnMatches(table.principalDepartmentId, principal.principalDepartmentId),
    columnMatches(table.principalAgentPersonaId, principal.principalAgentPersonaId),
    columnMatches(table.principalIntegrationAccessKeyId, principal.principalIntegrationAccessKeyId),
  )
}

async function assertPrincipalExists(
  tenantId: string,
  principalType: McpPrincipalType,
  principalId: string | null,
): Promise<void> {
  if (principalType === "tenant_default" || !principalId) return
  const table = PRINCIPAL_TABLES[principalType as keyof typeof PRINCIPAL_TABLES]
  const rows = await withTenantDbTransaction(tenantId, (tx) =>
    tx.select({ id: table.id }).from(table).where(eq(table.tenantId, tenantId)),
  )
  if (!rows.some((row) => row.id === principalId)) throw new ApiError(404, "Principal not found")
}

async function loadServer(tenantId: string, mcpServerId: string) {
  const rows = await db()
    .select({ id: mcpServerTable.id, name: mcpServerTable.name, slug: mcpServerTable.slug })
    .from(mcpServerTable)
    .where(and(eq(mcpServerTable.tenantId, tenantId), eq(mcpServerTable.id, mcpServerId)))
  const server = rows.find((row) => row.id === mcpServerId)
  if (!server) throw new ApiError(404, "MCP server not found")
  return server
}

async function loadServerToolIds(tenantId: string, mcpServerId: string): Promise<string[]> {
  const rows = await db()
    .select({ id: mcpToolTable.id, mcpServerId: mcpToolTable.mcpServerId, removedAt: mcpToolTable.removedAt })
    .from(mcpToolTable)
    .where(and(eq(mcpToolTable.tenantId, tenantId), eq(mcpToolTable.mcpServerId, mcpServerId)))
  return rows.filter((row) => row.mcpServerId === mcpServerId && row.removedAt === null).map((row) => row.id)
}

async function resolveCataloguePin(
  tenantId: string,
  mcpServerId: string,
  serverEffect: "allow" | "deny",
  requestedVersion: number,
): Promise<{ hash: string; version: number }> {
  const rows = await db()
    .select({
      mcpServerId: mcpServerDiscoveryTable.mcpServerId,
      catalogueHash: mcpServerDiscoveryTable.catalogueHash,
      catalogueVersion: mcpServerDiscoveryTable.catalogueVersion,
    })
    .from(mcpServerDiscoveryTable)
    .where(and(eq(mcpServerDiscoveryTable.tenantId, tenantId), eq(mcpServerDiscoveryTable.mcpServerId, mcpServerId)))
  const discovery = rows.find((row) => row.mcpServerId === mcpServerId)
  const hash = discovery?.catalogueHash ?? ""
  const version = discovery?.catalogueVersion ?? 0

  if (serverEffect === "deny") {
    return CATALOGUE_HASH_PATTERN.test(hash) ? { hash, version } : { hash: UNPINNED_CATALOGUE_HASH, version }
  }

  if (!CATALOGUE_HASH_PATTERN.test(hash)) {
    throw new ApiError(
      422,
      "This server has no discovered catalogue to pin; run discovery before granting access",
      "no_catalogue_to_pin",
    )
  }
  if (version !== requestedVersion) {
    throw new ApiError(
      422,
      `The catalogue has moved on; you pinned version ${requestedVersion} and the current version is ${version}`,
      "stale_catalogue_pin",
    )
  }
  return { hash, version }
}

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireRole(request, ["manage_ai", "view_configuration"])
    const filter = parseInput(listFilterSchema, Object.fromEntries(url.searchParams))

    const matchesPrincipal = (row: ResolvedPrincipal): boolean => {
      if (filter.principalType && row.principalType !== filter.principalType) return false
      if (!filter.principalId) return true
      return [
        row.principalUserId,
        row.principalRoleId,
        row.principalDepartmentId,
        row.principalAgentPersonaId,
        row.principalIntegrationAccessKeyId,
      ].includes(filter.principalId)
    }

    const page = { cursor: filter.cursor, limit: filter.limit }
    const scope = `mcp-grants:${filter.kind}:${filter.mcpServerId ?? ""}:${filter.principalType ?? ""}:${filter.principalId ?? ""}`
    if (filter.kind === "server") {
      const serverGrants = await db()
        .select()
        .from(mcpServerGrantTable)
        .where(eq(mcpServerGrantTable.tenantId, auth.tenantId))
      const matching = serverGrants
        .filter((row) => !filter.mcpServerId || row.mcpServerId === filter.mcpServerId)
        .filter(matchesPrincipal)
      return pageResponse(paginate(matching, page, { kind: scope, key: (row) => [0, row.id] }))
    }
    const toolGrants = await db().select().from(mcpToolGrantTable).where(eq(mcpToolGrantTable.tenantId, auth.tenantId))
    const serverToolIds = filter.mcpServerId ? await loadServerToolIds(auth.tenantId, filter.mcpServerId) : undefined
    const matching = toolGrants
      .filter((row) => !serverToolIds || serverToolIds.includes(row.mcpToolId))
      .filter(matchesPrincipal)
    return pageResponse(paginate(matching, page, { kind: scope, key: (row) => [0, row.id] }))
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    if (auth.session) validateCsrf(request, auth.session)
    const body = await parseBody(request, grantSetSchema)

    const principalId = "principalId" in body.principal ? body.principal.principalId : null
    const principal = principalColumns(body.principal.principalType, principalId)

    await assertPrincipalExists(auth.tenantId, body.principal.principalType, principalId)
    await loadServer(auth.tenantId, body.mcpServerId)

    const serverToolIds = await loadServerToolIds(auth.tenantId, body.mcpServerId)
    for (const entry of body.toolGrants) {
      if (!serverToolIds.includes(entry.mcpToolId)) {
        throw new ApiError(409, "A named tool does not belong to this server or is no longer present")
      }
    }

    const pin =
      body.serverEffect === "inherit"
        ? { hash: UNPINNED_CATALOGUE_HASH, version: 0 }
        : await resolveCataloguePin(auth.tenantId, body.mcpServerId, body.serverEffect, body.pinnedCatalogueVersion)

    const authorship = {
      tenantId: auth.tenantId,
      policyVersion: MCP_GRANT_POLICY_VERSION,
      enabled: true,
      reason: body.reason ?? null,
      createdByEmail: auth.email || null,
    }

    const { written, previous } = await db().transaction(async (tx) => {
      const [previousServerGrant] = await tx
        .delete(mcpServerGrantTable)
        .where(
          and(
            eq(mcpServerGrantTable.tenantId, auth.tenantId),
            eq(mcpServerGrantTable.mcpServerId, body.mcpServerId),
            samePrincipal(mcpServerGrantTable, principal),
          ),
        )
        .returning()

      const previousToolGrants =
        serverToolIds.length > 0
          ? await tx
              .delete(mcpToolGrantTable)
              .where(
                and(
                  eq(mcpToolGrantTable.tenantId, auth.tenantId),
                  samePrincipal(mcpToolGrantTable, principal),
                  inArray(mcpToolGrantTable.mcpToolId, serverToolIds),
                ),
              )
              .returning()
          : []

      const serverGrant =
        body.serverEffect === "inherit"
          ? null
          : (
              await tx
                .insert(mcpServerGrantTable)
                .values({
                  ...authorship,
                  ...principal,
                  mcpServerId: body.mcpServerId,
                  effect: body.serverEffect,
                  pinnedCatalogueHash: pin.hash,
                  pinnedCatalogueVersion: pin.version,
                })
                .returning()
            )[0]

      const toolGrants =
        body.toolGrants.length === 0
          ? []
          : await tx
              .insert(mcpToolGrantTable)
              .values(
                body.toolGrants.map((entry) => ({
                  ...authorship,
                  ...principal,
                  mcpToolId: entry.mcpToolId,
                  effect: entry.effect,
                })),
              )
              .returning()

      return {
        written: { serverGrant: serverGrant ?? null, toolGrants },
        previous: grantSetView(previousServerGrant, previousToolGrants),
      }
    })

    const allowCount =
      (body.serverEffect === "allow" ? 1 : 0) + body.toolGrants.filter((entry) => entry.effect === "allow").length
    const denyCount =
      (body.serverEffect === "deny" ? 1 : 0) + body.toolGrants.filter((entry) => entry.effect === "deny").length

    await recordConsoleChange(auth, request, 200, {
      resourceKey: `${body.mcpServerId}:${body.principal.principalType}:${principalId ?? ""}`,
      before: previous,
      after: grantSetView(written.serverGrant, written.toolGrants),
      details: {
        operation: "mcp.grant.set",
        principalType: body.principal.principalType,
        mcpServerId: body.mcpServerId,
        serverEffect: body.serverEffect,
        allowCount,
        denyCount,
      },
    })
    ConfigPublisher.publishConfigChanged(auth.tenantId, "mcp-servers")
    return Response.json({ data: written }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
