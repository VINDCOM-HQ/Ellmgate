import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { managedConfigListTable } from "#schema"
import { requireAuth, requireRole } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { apiErrorResponse, handleError, parseBody } from "#lib/server/api-utils.ts"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { ConfigLists } from "#lib/config-lists.ts"
import type { RequestHandler } from "./$types"

const NO_STORE = { "cache-control": "no-store" }

function configKeyOf(raw: string): ConfigLists.Key {
  const parsed = ConfigLists.Key.safeParse(raw)
  if (!parsed.success) throw validationError("configKey", "Unknown config list key")
  return parsed.data
}

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAuth(request)
    const configKey = configKeyOf(params.configKey)
    const [row] = await db()
      .select({ configKey: managedConfigListTable.configKey, entries: managedConfigListTable.entries })
      .from(managedConfigListTable)
      .where(and(eq(managedConfigListTable.tenantId, auth.tenantId), eq(managedConfigListTable.configKey, configKey)))
      .limit(1)
    const parsed = ConfigLists.Entry.safeParse(row)
    if (!parsed.success) return apiErrorResponse({ status: 404, message: "Config list not found" }, NO_STORE)
    const body: { data: ConfigLists.Entry } = { data: parsed.data }
    return Response.json(body, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const PUT: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const configKey = configKeyOf(params.configKey)
    const { entries } = await parseBody(request, ConfigLists.Replacement[configKey])

    const target = and(
      eq(managedConfigListTable.tenantId, auth.tenantId),
      eq(managedConfigListTable.configKey, configKey),
    )
    const saved = await db().transaction(async (tx) => {
      const [existing] = await tx
        .select({ id: managedConfigListTable.id, entries: managedConfigListTable.entries })
        .from(managedConfigListTable)
        .where(target)
      if (existing) {
        await tx.update(managedConfigListTable).set({ entries }).where(eq(managedConfigListTable.id, existing.id))
        return { created: false, before: { entries: existing.entries } }
      }
      await tx.insert(managedConfigListTable).values({ tenantId: auth.tenantId, configKey, entries })
      return { created: true, before: null }
    })

    const created = saved.created
    const status = created ? 201 : 200
    await recordConsoleChange(auth, request, status, {
      resource: "config-lists",
      resourceKey: configKey,
      before: saved.before,
      after: { entries },
    })
    ConfigPublisher.publishConfigChanged(auth.tenantId, "config-lists")
    const body: { data: ConfigLists.Entry } = { data: { configKey, entries } }
    return Response.json(body, {
      status,
      headers: created ? { ...NO_STORE, location: ConfigLists.itemPath(configKey) } : NO_STORE,
    })
  } catch (e) {
    return handleError(e)
  }
}
