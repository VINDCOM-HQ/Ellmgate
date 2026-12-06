import { SessionStore } from "#lib/server/session-store.ts"
import { revokeRefreshTokensForUser } from "#lib/server/oidc-authz.ts"
import { logger } from "#lib/server/server-logger.ts"

export interface UserCredentialRevocationInput {
  readonly tenantId: string
  readonly userUuid: string
  readonly subjects: readonly string[]
}

export interface UserCredentialRevocationResult {
  readonly sessionsRevoked: number | null
  readonly refreshTokensRevoked: number | null
}

function distinctSubjects(input: UserCredentialRevocationInput): string[] {
  return [...new Set([input.userUuid, ...input.subjects].filter((subject) => subject.length > 0))]
}

async function revokeForEach(
  subjects: readonly string[],
  revoke: (subject: string) => Promise<number>,
  failure: string,
): Promise<number | null> {
  try {
    const counts = await Promise.all(subjects.map(revoke))
    return counts.reduce((total, count) => total + count, 0)
  } catch (error) {
    logger.error(failure, { error })
    return null
  }
}

export async function revokeUserCredentials(
  input: UserCredentialRevocationInput,
): Promise<UserCredentialRevocationResult> {
  const subjects = distinctSubjects(input)
  const [sessionsRevoked, refreshTokensRevoked] = await Promise.all([
    revokeForEach(
      subjects,
      (subject) => SessionStore.revokeAllForUser(input.tenantId, subject),
      "Failed to revoke console sessions for a user",
    ),
    revokeForEach(
      subjects,
      (subject) => revokeRefreshTokensForUser(input.tenantId, subject),
      "Failed to revoke local agent refresh tokens for a user",
    ),
  ])
  return { sessionsRevoked, refreshTokensRevoked }
}
