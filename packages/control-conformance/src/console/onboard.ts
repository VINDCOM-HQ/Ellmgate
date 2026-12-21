import { z } from "zod"
import type { SourceAddress } from "../stack/loopback-http"
import { SIGN_IN_LIMITED_STATUS, withinSignInLimit } from "../stack/sign-in-limit"
import { ENGINE_CLIENT_ID, ENGINE_SCOPE, pkce, postForm } from "../webui/sign-in"

const CodeReply = z.object({ authorization_code: z.string().min(1) }).passthrough()
const ChangeRequired = z.object({ error: z.literal("insufficient_authorization"), auth_session: z.string().min(43) })
const TokenReply = z.object({ access_token: z.string().min(1) }).passthrough()

export type ChallengeClient = { readonly clientId: string; readonly scope: string }

export const TUI_CLIENT: ChallengeClient = { clientId: ENGINE_CLIENT_ID, scope: ENGINE_SCOPE }

export async function onboardLocalUser(
  consoleUrl: string,
  input: { readonly email: string; readonly temporaryPassword: string; readonly password: string },
  client: ChallengeClient = TUI_CLIENT,
  source: SourceAddress = null,
): Promise<string> {
  const changed = await withinSignInLimit("new local user onboarding", async () => {
    const codes = pkce()
    const common = {
      client_id: client.clientId,
      response_type: "code",
      scope: client.scope,
      code_challenge: codes.challenge,
      code_challenge_method: "S256",
    }
    const first = await postForm(
      `${consoleUrl}/api/oidc/authorize-challenge`,
      {
        ...common,
        username: input.email,
        password: input.temporaryPassword,
      },
      source,
    )
    if (first.status === SIGN_IN_LIMITED_STATUS) return { ...first, verifier: codes.verifier }
    const change = ChangeRequired.safeParse(first.body)
    if (!change.success)
      throw new Error(
        `the first sign-in of a new local user answered ${first.status} instead of asking for a new password`,
      )
    const response = await postForm(
      `${consoleUrl}/api/oidc/authorize-challenge`,
      {
        ...common,
        auth_session: change.data.auth_session,
        new_password: input.password,
      },
      source,
    )
    return { ...response, verifier: codes.verifier }
  })
  const code = CodeReply.safeParse(changed.body)
  if (!code.success) throw new Error(`setting the new local user's password answered ${changed.status}`)
  const token = await postForm(
    `${consoleUrl}/api/oidc/token`,
    {
      grant_type: "authorization_code",
      client_id: client.clientId,
      code: code.data.authorization_code,
      code_verifier: changed.verifier,
    },
    source,
  )
  const parsed = TokenReply.safeParse(token.body)
  if (!parsed.success) throw new Error(`the token request for the new local user answered ${token.status}`)
  return parsed.data.access_token
}
