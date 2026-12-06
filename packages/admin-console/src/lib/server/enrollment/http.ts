import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { invalidRequest, type InvalidRequestIssue } from "@vindcom/platform-core/http/api-error"
import { apiErrorResponse } from "#lib/server/api-utils.ts"

export const NO_STORE = { "cache-control": "no-store" } as const

export function enrollmentFailedResponse(): Response {
  return apiErrorResponse(
    {
      status: 401,
      code: EnrollmentProtocol.ENROLLMENT_FAILED,
      message: "Enrolment failed. Check the token and the console address, or ask IT for a new token.",
    },
    NO_STORE,
  )
}

export function enrollmentUnavailableResponse(): Response {
  return apiErrorResponse(
    {
      status: 503,
      code: "enrollment_unavailable",
      message: "Enrolment is temporarily unavailable. Try again shortly.",
      retryAfterSeconds: 30,
    },
    NO_STORE,
  )
}

export function rateLimitedResponse(): Response {
  return apiErrorResponse(
    {
      status: 429,
      code: "rate_limited",
      message: "Too many attempts. Wait a minute and try again.",
      retryAfterSeconds: 60,
    },
    NO_STORE,
  )
}

export const UNREADABLE_BODY: readonly InvalidRequestIssue[] = [
  { path: "", message: "The body must be JSON within the size limit" },
]

export function invalidRequestResponse(issues: readonly InvalidRequestIssue[]): Response {
  const refusal = invalidRequest(issues)
  return apiErrorResponse(
    { status: refusal.status, code: refusal.code, message: refusal.message, details: refusal.details },
    NO_STORE,
  )
}

export function codedErrorResponse(
  status: number,
  code: string,
  message: string,
  headers: Readonly<Record<string, string>> = {},
): Response {
  return apiErrorResponse({ status: status, code: code, message: message }, { ...NO_STORE, ...headers })
}
