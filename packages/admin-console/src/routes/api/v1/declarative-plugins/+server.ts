import { z } from "zod"
import { and, eq } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { declarativePluginTable } from "#schema"
import { requireAuth, requireRole } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { apiErrorResponse, createdResponse, handleError, parseBody } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { encryptTenantField, readTenantField } from "#lib/server/secret-fields.ts"
import { validateDeclarativePluginIdentity } from "#lib/server/declarative-plugin-validation.ts"
import type { RequestHandler } from "./$types"
import { invalidRequest } from "@vindcom/platform-core/http/api-error"
import { createdOnce } from "#lib/server/created-once.ts"

const MASKED_SENTINEL = "••••••"

type PluginRow = typeof declarativePluginTable.$inferSelect

async function maskRow(row: PluginRow, tenantId: string) {
  const secrets = await readTenantField<Record<string, string>>(
    row.secretsEnc,
    tenantId,
    {},
    "declarative_plugin.secrets",
  )
  const { secretsEnc: _secretsEnc, ...rest } = row
  return { ...rest, secrets: Object.fromEntries(Object.keys(secrets).map((k) => [k, MASKED_SENTINEL])) }
}

const namePattern = /^[a-z0-9][a-z0-9-]*$/

const createSchema = z
  .object({
    name: z.string().min(1).max(128).regex(namePattern),
    description: z.string().max(512).default(""),
    manifest: z.record(z.string(), z.unknown()),
    allowedHosts: z.array(z.string().min(1)).max(64).default([]),
    secrets: z.record(z.string(), z.string()).default({}),
    enabled: z.boolean().default(true),
  })
  .strict()

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAuth(request)
    const rows = await withTenantDbTransaction(auth.tenantId, (tx) =>
      tx.select().from(declarativePluginTable).where(eq(declarativePluginTable.tenantId, auth.tenantId)),
    )
    return Response.json({ data: await Promise.all(rows.map((r) => maskRow(r, auth.tenantId))) })
  } catch (e) {
    return handleError(e)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const body = await parseBody(request, createSchema)
    return await createdOnce("declarative-plugins", request, auth, body, async () => {
      const manifestErrors = validateDeclarativePluginIdentity(body.name, body.manifest)
      if (manifestErrors.length > 0) {
        throw invalidRequest(manifestErrors.map((message) => ({ path: "manifest", message })))
      }

      const [duplicate] = await withTenantDbTransaction(auth.tenantId, (tx) =>
        tx
          .select({ id: declarativePluginTable.id })
          .from(declarativePluginTable)
          .where(and(eq(declarativePluginTable.tenantId, auth.tenantId), eq(declarativePluginTable.name, body.name)))
          .limit(1),
      )
      if (duplicate) {
        return apiErrorResponse({ status: 409, message: "A declarative plugin with this name already exists" })
      }

      const secretsEnc =
        Object.keys(body.secrets).length > 0
          ? await encryptTenantField(body.secrets, auth.tenantId, "declarative_plugin.secrets")
          : null

      const [created] = await withTenantDbTransaction(auth.tenantId, (tx) =>
        tx
          .insert(declarativePluginTable)
          .values({
            tenantId: auth.tenantId,
            name: body.name,
            description: body.description,
            manifest: body.manifest,
            allowedHosts: body.allowedHosts,
            secretsEnc,
            enabled: body.enabled,
          })
          .returning(),
      )

      await recordConsoleChange(auth, request, 201, { resourceId: created!.id, before: null, after: created! })
      ConfigPublisher.publishConfigChanged(auth.tenantId, "declarativePlugins")
      return createdResponse(request, created!.id, { data: await maskRow(created!, auth.tenantId) })
    })
  } catch (e) {
    return handleError(e)
  }
}
