import { eq } from "drizzle-orm"
import { db } from "#db"
import { webSearchPolicyTable } from "#schema"
import { WebSearchPolicy } from "@vindcom/platform-core/schemas/web-search-policy"
import { computeETag } from "#lib/server/api-utils.ts"
import { assertIfMatch, type IfMatch } from "#lib/server/conditional-request.ts"

type PolicyRow = typeof webSearchPolicyTable.$inferSelect

export type WebSearchPolicyView = {
  readonly mode: "blocklist" | "allowlist"
  readonly blockedDomains: readonly string[]
  readonly blockedCategories: readonly string[]
  readonly allowedDomains: readonly string[]
  readonly enabled: boolean
  readonly enforcement: "enforce" | "observe"
  readonly recordSearchTerms: boolean
  readonly allowLocalServices: boolean
}

export type WebSearchPolicyPatch = Partial<{
  mode: "blocklist" | "allowlist"
  blockedDomains: string[]
  blockedCategories: string[]
  allowedDomains: string[]
  enabled: boolean
  enforcement: "enforce" | "observe"
  recordSearchTerms: boolean
  allowLocalServices: boolean
}>

export type VersionedWebSearchPolicy = { readonly view: WebSearchPolicyView; readonly etag: string }

export type SavedWebSearchPolicy = VersionedWebSearchPolicy & {
  readonly rowId: string
  readonly previous: WebSearchPolicyView | null
}

export const DEFAULT_WEB_SEARCH_POLICY_VIEW: WebSearchPolicyView = Object.freeze({
  mode: "blocklist",
  blockedDomains: [],
  blockedCategories: [],
  allowedDomains: [],
  enabled: true,
  enforcement: "enforce",
  recordSearchTerms: false,
  allowLocalServices: true,
})

export function toWebSearchPolicyView(row: PolicyRow): WebSearchPolicyView {
  return {
    mode: row.mode === "allowlist" ? "allowlist" : "blocklist",
    blockedDomains: row.blockedDomains ?? [],
    blockedCategories: WebSearchPolicy.normalizeCategories(row.blockedCategories),
    allowedDomains: row.allowedDomains ?? [],
    enabled: row.enabled,
    enforcement: row.enforcement === "observe" ? "observe" : "enforce",
    recordSearchTerms: row.recordSearchTerms === true,
    allowLocalServices: row.allowLocalServices !== false,
  }
}

async function versioned(view: WebSearchPolicyView): Promise<VersionedWebSearchPolicy> {
  return { view, etag: await computeETag(view) }
}

export async function readWebSearchPolicy(tenantId: string): Promise<VersionedWebSearchPolicy> {
  const [row] = await db()
    .select()
    .from(webSearchPolicyTable)
    .where(eq(webSearchPolicyTable.tenantId, tenantId))
    .limit(1)
  return versioned(row ? toWebSearchPolicyView(row) : DEFAULT_WEB_SEARCH_POLICY_VIEW)
}

function definedFields(patch: WebSearchPolicyPatch): WebSearchPolicyPatch {
  return Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined))
}

export async function saveWebSearchPolicy(
  tenantId: string,
  precondition: IfMatch,
  patch: WebSearchPolicyPatch,
): Promise<SavedWebSearchPolicy> {
  const changes = definedFields(patch)
  return db().transaction(async (tx) => {
    const created = await tx
      .insert(webSearchPolicyTable)
      .values({ tenantId })
      .onConflictDoNothing({ target: webSearchPolicyTable.tenantId })
      .returning({ id: webSearchPolicyTable.id })
    const [locked] = await tx
      .select()
      .from(webSearchPolicyTable)
      .where(eq(webSearchPolicyTable.tenantId, tenantId))
      .for("update")
    if (!locked) throw new Error("web search policy row could not be locked")
    const current = await versioned(toWebSearchPolicyView(locked))
    assertIfMatch(precondition, current.etag)
    const [row] =
      Object.keys(changes).length === 0
        ? [locked]
        : await tx
            .update(webSearchPolicyTable)
            .set(changes)
            .where(eq(webSearchPolicyTable.tenantId, tenantId))
            .returning()
    if (!row) throw new Error("web search policy row could not be updated")
    const saved = await versioned(toWebSearchPolicyView(row))
    return { ...saved, rowId: row.id, previous: created.length > 0 ? null : current.view }
  })
}
