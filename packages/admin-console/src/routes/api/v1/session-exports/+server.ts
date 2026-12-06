import { z } from "zod"
import { Page } from "@vindcom/platform-core/http/page"
import { requireAuth } from "#lib/server/auth.ts"
import { parseInput } from "#lib/server/api-utils.ts"
import { pageResponse, paginate } from "#lib/server/paginate.ts"
import { buildContext, enforceCsrf, errorResponse, stored } from "#lib/server/session-export/http.ts"
import { listExports, uploadExport } from "#lib/server/session-export/service.ts"
import type { RequestHandler } from "./$types"

const ListQuery = z.strictObject({
  scope: z.string().max(16).optional(),
  ...Page.queryShape({ defaultLimit: 100, maxLimit: 200 }),
})

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireAuth(request)
    const query = parseInput(ListQuery, Object.fromEntries(url.searchParams))
    const ctx = await buildContext(auth, request)
    const exports = await listExports(ctx, query.scope ?? null)
    return pageResponse(
      paginate(exports, query, {
        kind: `session-exports:${query.scope ?? "mine"}`,
        key: (summary) => [-(Date.parse(summary.createdAt) || 0), summary.id],
      }),
    )
  } catch (e) {
    return errorResponse(e)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAuth(request)
    enforceCsrf(auth, request)
    const ctx = await buildContext(auth, request)
    const result = await uploadExport(ctx)
    return stored(request, result.data, result.status)
  } catch (e) {
    return errorResponse(e)
  }
}
