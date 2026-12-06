import { z } from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { DlpEventListQuery } from "#lib/server/dlp-event-input.ts"
import { decodePageCursor, invalidCursor, keysetPage, microsecondInstant, pageResponse } from "#lib/server/paginate.ts"
import { loadSecurityPolicies } from "#lib/server/enterprise/loaders/security-policies.ts"
import type { RequestHandler } from "./$types"

const PAGE_KIND = "dlp-events"

function before(cursor: string | undefined): { position: string; id: string } | null {
  if (cursor === undefined) return null
  const [position, id] = decodePageCursor(cursor, PAGE_KIND)
  const parsedId = z.string().uuid().safeParse(id)
  if (!parsedId.success) throw invalidCursor()
  return { position: microsecondInstant(position), id: parsedId.data }
}

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireRole(request, ["manage_security", "view_configuration"])
    await requireLicenseFeature(auth.tenantId, "dataProtection")
    const policies = await loadSecurityPolicies()
    const query = parseInput(DlpEventListQuery, Object.fromEntries(url.searchParams))
    const rows = await policies.listDlpEvents({
      tenantId: auth.tenantId,
      days: query.days,
      category: query.category ?? null,
      limit: query.limit + 1,
      before: before(query.cursor),
    })
    const page = keysetPage(rows, query.limit, { kind: PAGE_KIND, key: (row) => [row.position, row.record.id] })
    return pageResponse({ data: page.data.map((row) => row.record), nextCursor: page.nextCursor })
  } catch (e) {
    return handleError(e)
  }
}
