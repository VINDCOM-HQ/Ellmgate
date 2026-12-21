import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, eq, isNull, lt, or, sql } from "drizzle-orm"
import { db } from "#db"
import { userTable } from "#schema"
import { subjectMatcher } from "#lib/server/subject-matcher.ts"
import type { SubjectSpace } from "#lib/server/subject-space.ts"
import { logger } from "#lib/server/server-logger.ts"
import { isGuestClaims } from "#lib/server/directory-identity.ts"
import { decodeJwtPayload } from "#lib/server/jwt-decode.ts"
import { presentedBearer } from "#lib/server/bearer.ts"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"

const MAX_GROUPS = 500
const FUTURE_SKEW_MS = 5 * 60_000

export type InteractiveSignIn = {
  readonly tenantId: string
  readonly subject: string
  readonly subjectSpace: SubjectSpace
  readonly groups: readonly string[] | null
  readonly guest: boolean | null
  readonly at: Date
  readonly credentialVersion?: number
}

export function snapshotGroups(groups: readonly string[] | null): string[] | null {
  if (!groups) return null
  const external = ReservedGroups.withoutReserved(groups)
  return [...new Set(external.filter((group) => group.length > 0 && group.length <= 256))].slice(0, MAX_GROUPS)
}

export async function recordInteractiveSignIn(input: InteractiveSignIn): Promise<void> {
  if (input.at.getTime() > nowMs() + FUTURE_SKEW_MS || !input.subject) return
  const subject = subjectMatcher(input.subject, input.subjectSpace)
  if (subject === null) return
  const groups = snapshotGroups(input.groups)
  const at = sql`${input.at.toISOString()}::timestamptz`
  try {
    await db()
      .update(userTable)
      .set({
        lastInteractiveSignInAt: at,
        ...(input.guest === null ? {} : { isGuest: input.guest }),
        ...(groups ? { idpGroupsSnapshot: groups, idpGroupsSnapshotAt: at } : {}),
      })
      .where(
        and(
          eq(userTable.tenantId, input.tenantId),
          subject,
          or(isNull(userTable.lastInteractiveSignInAt), lt(userTable.lastInteractiveSignInAt, at)),
          input.credentialVersion === undefined ? undefined : eq(userTable.credentialVersion, input.credentialVersion),
        ),
      )
  } catch (error) {
    logger.warn("interactive sign-in could not be recorded", {
      reason: error instanceof Error ? error.name : "unknown",
    })
  }
}

export function bearerOf(request: Request): string | null {
  return presentedBearer(request)
}

export function guestFromToken(token: string | null): boolean | null {
  if (!token) return null
  try {
    return isGuestClaims(decodeJwtPayload(token))
  } catch {
    return null
  }
}
