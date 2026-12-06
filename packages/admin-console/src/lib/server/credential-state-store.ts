import { nowMs } from "@vindcom/admin-console-core/clock"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { and, eq, sql } from "drizzle-orm"
import { db } from "#db"
import { userTable } from "#schema"
import { subjectMatcher } from "#lib/server/subject-matcher.ts"
import type { SubjectSpace } from "#lib/server/subject-space.ts"

export interface CredentialState {
  readonly credentialVersion: number
  readonly tokensValidAfter: Date | null
  readonly enabled: boolean
}

export interface CredentialBump {
  readonly credentialVersion: number
  readonly tokensValidAfter: Date | null
}

function nextWholeSecond(): string {
  return new Date(Math.ceil(nowMs() / 1000) * 1000).toISOString()
}

export namespace CredentialStateStore {
  export async function read(
    tenantId: string,
    subject: string,
    space: SubjectSpace | undefined,
  ): Promise<CredentialState | null> {
    if (space === undefined) throw new ApiError(401, "Authentication failed")
    const matcher = subjectMatcher(subject, space)
    if (matcher === null) return null
    const [user] = await db()
      .select({
        credentialVersion: userTable.credentialVersion,
        tokensValidAfter: userTable.tokensValidAfter,
        enabled: userTable.enabled,
      })
      .from(userTable)
      .where(and(eq(userTable.tenantId, tenantId), matcher))
      .limit(1)
    return user ?? null
  }

  export function bump() {
    return {
      credentialVersion: sql`${userTable.credentialVersion} + 1`,
      tokensValidAfter: sql`GREATEST(${nextWholeSecond()}::timestamptz, ${userTable.tokensValidAfter} + interval '1 second')`,
    }
  }

  export const bumped = {
    credentialVersion: userTable.credentialVersion,
    tokensValidAfter: userTable.tokensValidAfter,
  }
}
