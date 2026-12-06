import { parseBody, handleError } from "#lib/server/api-utils.ts"
import { SignInBody } from "#lib/server/browser-sessions/sign-in-body.ts"
import { signInWithPassword } from "#lib/server/browser-sessions/password-sign-in.ts"
import { signInWithCode } from "#lib/server/browser-sessions/code-sign-in.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request, cookies }) => {
  try {
    const body = await parseBody(request, SignInBody.Schema)
    if (body.grant === "password") return await signInWithPassword({ request, cookies, body })
    return await signInWithCode({ request, cookies, body })
  } catch (e) {
    return handleError(e)
  }
}
