import { resolveAuthMode } from "#lib/server/auth-mode.ts"
import { requestClientAddress } from "#lib/server/client-address.ts"
import { ChallengeRequest } from "#lib/server/authorization-challenge/challenge-request.ts"
import { ChallengeResponse } from "#lib/server/authorization-challenge/challenge-response.ts"
import { ChallengeSignIn } from "#lib/server/authorization-challenge/challenge-sign-in.ts"
import { ChallengePasswordChange } from "#lib/server/authorization-challenge/challenge-password-change.ts"
import type { RequestHandler } from "./$types"

async function signIn(request: ChallengeRequest.Valid & { kind: "password" }, clientIp: string): Promise<Response> {
  const outcome = await ChallengeSignIn.signIn({ ...request, clientIp })
  switch (outcome.kind) {
    case "code":
      return ChallengeResponse.code(outcome.code)
    case "password_change_required":
      return ChallengeResponse.passwordChangeRequired(outcome.authSession)
    case "temporary_password_expired":
      return ChallengeResponse.temporaryPasswordExpired()
    case "rate_limited":
      return ChallengeResponse.rateLimited(outcome.retryAfterSeconds)
    case "invalid_credentials":
      return ChallengeResponse.invalidCredentials()
  }
}

async function changePassword(
  request: ChallengeRequest.Valid & { kind: "password_change" },
  clientIp: string,
  raw: Request,
): Promise<Response> {
  const outcome = await ChallengePasswordChange.change({ ...request, clientIp, request: raw })
  switch (outcome.kind) {
    case "code":
      return ChallengeResponse.code(outcome.code)
    case "invalid_new_password":
      return ChallengeResponse.invalidNewPassword(outcome.authSession, outcome.message)
    case "rate_limited":
      return ChallengeResponse.rateLimited(outcome.retryAfterSeconds)
    case "invalid_session":
      return ChallengeResponse.invalidSession()
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    if (resolveAuthMode() !== "local") return ChallengeResponse.error("invalid_request", 404)
    if (!ChallengeRequest.isForm(request)) return ChallengeResponse.error("invalid_request")
    const form = await request.formData().catch(() => null)
    if (!form) return ChallengeResponse.error("invalid_request")
    const parsed = ChallengeRequest.parse(form)
    if (parsed.kind === "error") return ChallengeResponse.error(parsed.error)
    const clientIp = requestClientAddress(request)
    return parsed.request.kind === "password"
      ? await signIn(parsed.request, clientIp)
      : await changePassword(parsed.request, clientIp, request)
  } catch {
    return ChallengeResponse.error("server_error", 500)
  }
}
