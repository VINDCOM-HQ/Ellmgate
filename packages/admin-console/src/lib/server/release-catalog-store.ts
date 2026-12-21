import { and, eq, lt } from "drizzle-orm"
import {
  type ReleaseCatalog,
  type ReleaseChannel,
  type ReleaseEdition,
} from "@vindcom/platform-core/version/release-catalog"
import { withTenantDbTransaction } from "#db"
import { releaseCatalogTable } from "#schema"
import { verifyReleaseCatalog, type ReleaseCatalogKeys, type VerifiedReleaseCatalog } from "./release-catalog-signature"

export async function storeReleaseCatalog(tenantId: string, verified: VerifiedReleaseCatalog, signed: string): Promise<void> {
  const { catalog, payloadHash } = verified
  const current = {
    tenantId,
    edition: catalog.edition,
    channel: catalog.channel,
    revision: catalog.revision,
    payloadHash,
    signed,
  }
  await withTenantDbTransaction(tenantId, async (tx) => {
    await tx.insert(releaseCatalogTable).values(current).onConflictDoUpdate({
      target: [releaseCatalogTable.tenantId, releaseCatalogTable.edition, releaseCatalogTable.channel],
      set: { revision: current.revision, payloadHash, signed },
      setWhere: lt(releaseCatalogTable.revision, current.revision),
    })
  })
}

export async function readCurrentReleaseCatalog(
  tenantId: string,
  edition: ReleaseEdition,
  channel: ReleaseChannel,
  keys: ReleaseCatalogKeys,
  now: Date,
): Promise<ReleaseCatalog | null> {
  const [row] = await withTenantDbTransaction(tenantId, (tx) => tx
    .select({ signed: releaseCatalogTable.signed, revision: releaseCatalogTable.revision, payloadHash: releaseCatalogTable.payloadHash })
    .from(releaseCatalogTable)
    .where(and(
      eq(releaseCatalogTable.tenantId, tenantId),
      eq(releaseCatalogTable.edition, edition),
      eq(releaseCatalogTable.channel, channel),
    ))
    .limit(1))

  if (!row) return null
  const verified = verifyReleaseCatalog(row.signed, { edition, channel, keys, now })
  if (verified?.catalog.revision !== row.revision || verified.payloadHash !== row.payloadHash) return null
  return verified.catalog
}
