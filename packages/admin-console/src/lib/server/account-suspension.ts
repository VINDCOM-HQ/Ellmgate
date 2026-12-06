import { ApiError } from "#lib/server/api-utils.ts"
import { findAgentCallerUser } from "#lib/server/agent-caller.ts"
import type { SubjectSpace } from "#lib/server/subject-space.ts"

export const ACCOUNT_SUSPENDED_CODE = "account_suspended"
export const ACCOUNT_SUSPENDED_MESSAGE = "Your account has been suspended by your organisation."

export function isSuspended(user: { suspendedAt: Date | null } | null | undefined): boolean {
  return Boolean(user?.suspendedAt)
}

export function accountSuspendedError(): ApiError {
  return new ApiError(403, ACCOUNT_SUSPENDED_MESSAGE, ACCOUNT_SUSPENDED_CODE)
}

export function assertNotSuspended(user: { suspendedAt: Date | null } | null | undefined): void {
  if (isSuspended(user)) throw accountSuspendedError()
}

export async function assertCallerNotSuspended(
  tenantId: string,
  subject: string,
  space: SubjectSpace | undefined,
): Promise<void> {
  assertNotSuspended(await findAgentCallerUser(tenantId, subject, space))
}
