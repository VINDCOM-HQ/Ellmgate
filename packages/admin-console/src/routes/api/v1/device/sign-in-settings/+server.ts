import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { apiErrorResponse, handleError } from "#lib/server/api-utils.ts"
import { currentSignInSettings } from "#lib/server/sign-in-settings.ts"
import { signSignInSettings } from "#lib/server/sign-in-settings-signature.ts"
import type { RequestHandler } from "./$types"
import { validationError } from "@vindcom/platform-core/http/api-error"

const NOT_CONFIGURED_RETRY_SECONDS = 60

export const GET: RequestHandler = async ({ request }) => {
  try {
    const nonce = ConfigSignature.acceptableNonce(request.headers.get(ConfigSignature.NONCE_HEADER))
    if (!nonce) {
      throw validationError(ConfigSignature.NONCE_HEADER, "Send a request nonce")
    }
    const settings = await currentSignInSettings()
    if (!settings) {
      return apiErrorResponse({
        status: 503,
        code: "sign_in_not_configured",
        message: "Sign-in is not configured on this console",
        retryAfterSeconds: NOT_CONFIGURED_RETRY_SECONDS,
      })
    }
    const rawBody = JSON.stringify(settings)
    const signature = await signSignInSettings({ rawBody, nonce })
    return new Response(rawBody, {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        [ConfigSignature.SIGNATURE_HEADER]: signature,
      },
    })
  } catch (e) {
    return handleError(e)
  }
}
