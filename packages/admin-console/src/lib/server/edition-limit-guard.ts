import { sql } from "drizzle-orm"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { LICENSE_REQUIRED } from "@vindcom/platform-core/http/license-refusal"
import type { LicenseTransaction } from "#lib/server/license-enforcement.ts"
import { EditionLimitState } from "#lib/server/edition-limit-state.ts"
import {
  EDITION_LIMIT_REQUIREMENT,
  allowsAdding,
  importRefusalMessage,
  limitOf,
  refusalMessage,
  type LimitedResource,
} from "#lib/edition-limits.ts"

export namespace EditionLimitGuard {
  export function refusal(resource: LimitedResource, limit: number): ApiError {
    return new ApiError(403, refusalMessage(resource, limit), LICENSE_REQUIRED, {
      details: { requirement: EDITION_LIMIT_REQUIREMENT, resource, limit },
    })
  }

  function counted(resource: LimitedResource, names: readonly string[]): number {
    if (resource !== "customPersonas") return names.length
    return names.filter((name) => EditionLimitState.isCustomPersona(name)).length
  }

  async function lock(tx: LicenseTransaction, tenantId: string, resource: LimitedResource): Promise<void> {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`edition-limit:${resource}:${tenantId}`}, 0))`)
  }

  async function exceededLimit(
    tx: LicenseTransaction,
    tenantId: string,
    resource: LimitedResource,
    names: readonly string[],
    replacing: boolean,
  ): Promise<number | null> {
    const adding = counted(resource, names)
    if (adding === 0) return null
    await lock(tx, tenantId, resource)
    const limit = limitOf(await EditionLimitState.editionFor(tenantId, tx), resource)
    if (limit === null) return null
    const current = replacing ? 0 : await EditionLimitState.countFor(tx, tenantId, resource)
    return allowsAdding(limit, current, adding) ? null : limit
  }

  export async function assertCanAdd(
    tx: LicenseTransaction,
    tenantId: string,
    resource: LimitedResource,
    names: readonly string[],
  ): Promise<void> {
    const limit = await exceededLimit(tx, tenantId, resource, names, false)
    if (limit !== null) throw refusal(resource, limit)
  }

  export async function importRefusal(
    tx: LicenseTransaction,
    tenantId: string,
    resource: LimitedResource,
    names: readonly string[],
    replacing: boolean,
  ): Promise<string | null> {
    const limit = await exceededLimit(tx, tenantId, resource, names, replacing)
    return limit === null ? null : importRefusalMessage(resource, limit)
  }
}
