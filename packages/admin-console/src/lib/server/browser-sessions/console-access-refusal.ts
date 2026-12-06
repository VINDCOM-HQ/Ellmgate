import { apiErrorResponse } from "#lib/server/api-utils.ts"
import { auditAuthEvent } from "#lib/server/auth.ts"
import { ConsoleAccess } from "#lib/server/console-access.ts"
import type { SubjectSpace } from "#lib/server/subject-space.ts"

export async function consoleSignInRefusal(input: {
  readonly tenantId: string
  readonly userId: string
  readonly subjectSpace: SubjectSpace
  readonly clientIp: string
  readonly path: string
}): Promise<Response> {
  await auditAuthEvent("auth_failure", {
    tenantId: input.tenantId,
    userId: input.userId,
    subjectSpace: input.subjectSpace,
    reason: ConsoleAccess.REFUSAL_CODE,
    ip: input.clientIp,
    path: input.path,
  })
  return apiErrorResponse(
    { status: 403, code: ConsoleAccess.REFUSAL_CODE, message: ConsoleAccess.REFUSAL_MESSAGE },
    { "Cache-Control": "no-store" },
  )
}
