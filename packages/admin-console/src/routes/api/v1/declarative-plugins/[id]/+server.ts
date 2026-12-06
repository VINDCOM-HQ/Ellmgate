import { z } from "zod"
import { and, eq } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { declarativePluginTable } from "#schema"
import { requireAuth, requireRole } from "#lib/server/auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { parseBody, parseInput, handleError, apiErrorResponse } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { encryptTenantField, readTenantField } from "#lib/server/secret-fields.ts"
import { validateDeclarativePluginIdentity } from "#lib/server/declarative-plugin-validation.ts"
import type { RequestHandler } from "./$types"
import { invalidRequest } from "@vindcom/platform-core/http/api-error"

const MASKED_SENTINEL = "••••••"

const PluginId = z.string().uuid()

const namePattern = /^[a-z0-9][a-z0-9-]*$/

const updateSchema = z
  .object({
    name: z.string().min(1).max(128).regex(namePattern).optional(),
    description: z.string().max(512).optional(),
    manifest: z.record(z.string(), z.unknown()).optional(),
    allowedHosts: z.array(z.string().min(1)).max(64).optional(),
    secrets: z.record(z.string(), z.string()).optional(),
    enabled: z.boolean().optional(),
  })
  .strict()

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAuth(request)
    const id = parseInput(PluginId, params.id)
    const [row] = await withTenantDbTransaction(auth.tenantId, (tx) =>
      tx
        .select()
        .from(declarativePluginTable)
        .where(and(eq(declarativePluginTable.id, id), eq(declarativePluginTable.tenantId, auth.tenantId)))
        .limit(1),
    )
    if (!row) return apiErrorResponse({ status: 404, message: "Declarative plugin not found" })
    const storedSecrets = await readTenantField<Record<string, string>>(
      row.secretsEnc,
      auth.tenantId,
      {},
      "declarative_plugin.secrets",
    )
    const { secretsEnc: _secretsEnc, ...rest } = row
    return Response.json({
      data: { ...rest, secrets: Object.fromEntries(Object.keys(storedSecrets).map((k) => [k, MASKED_SENTINEL])) },
    })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const id = parseInput(PluginId, params.id)
    const body = await parseBody(request, updateSchema)

    const [existing] = await withTenantDbTransaction(auth.tenantId, (tx) =>
      tx
        .select()
        .from(declarativePluginTable)
        .where(and(eq(declarativePluginTable.id, id), eq(declarativePluginTable.tenantId, auth.tenantId)))
        .limit(1),
    )
    if (!existing) {
      return apiErrorResponse({ status: 404, message: "Declarative plugin not found" })
    }

    const effectiveName = body.name ?? existing.name
    const effectiveManifest = body.manifest ?? existing.manifest
    const manifestErrors = validateDeclarativePluginIdentity(effectiveName, effectiveManifest)
    if (manifestErrors.length > 0) {
      throw invalidRequest(manifestErrors.map((message) => ({ path: "manifest", message })))
    }

    if (body.name && body.name !== existing.name) {
      const requestedName = body.name
      const [duplicate] = await withTenantDbTransaction(auth.tenantId, (tx) =>
        tx
          .select({ id: declarativePluginTable.id })
          .from(declarativePluginTable)
          .where(
            and(eq(declarativePluginTable.tenantId, auth.tenantId), eq(declarativePluginTable.name, requestedName)),
          )
          .limit(1),
      )
      if (duplicate) {
        return apiErrorResponse({ status: 409, message: "A declarative plugin with this name already exists" })
      }
    }

    const { secrets, ...scalarFields } = body
    const updateData: Record<string, unknown> = { ...scalarFields, updatedAt: new Date() }
    if (secrets !== undefined) {
      updateData.secretsEnc =
        Object.keys(secrets).length > 0
          ? await encryptTenantField(secrets, auth.tenantId, "declarative_plugin.secrets")
          : null
    }

    const [updated] = await withTenantDbTransaction(auth.tenantId, (tx) =>
      tx
        .update(declarativePluginTable)
        .set(updateData)
        .where(and(eq(declarativePluginTable.id, id), eq(declarativePluginTable.tenantId, auth.tenantId)))
        .returning(),
    )

    await auditLog(auth, request, 200)
    ConfigPublisher.publishConfigChanged(auth.tenantId, "declarativePlugins")
    const storedSecrets = await readTenantField<Record<string, string>>(
      updated!.secretsEnc,
      auth.tenantId,
      {},
      "declarative_plugin.secrets",
    )
    const { secretsEnc: _secretsEnc, ...rest } = updated!
    return Response.json({
      data: { ...rest, secrets: Object.fromEntries(Object.keys(storedSecrets).map((k) => [k, MASKED_SENTINEL])) },
    })
  } catch (e) {
    return handleError(e)
  }
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const id = parseInput(PluginId, params.id)
    const [deleted] = await withTenantDbTransaction(auth.tenantId, (tx) =>
      tx
        .delete(declarativePluginTable)
        .where(and(eq(declarativePluginTable.id, id), eq(declarativePluginTable.tenantId, auth.tenantId)))
        .returning(),
    )
    if (!deleted) {
      return apiErrorResponse({ status: 404, message: "Declarative plugin not found" })
    }
    await auditLog(auth, request, 204)
    ConfigPublisher.publishConfigChanged(auth.tenantId, "declarativePlugins")
    return new Response(null, { status: 204 })
  } catch (e) {
    return handleError(e)
  }
}
