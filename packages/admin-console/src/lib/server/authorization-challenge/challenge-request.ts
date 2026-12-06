import { z } from "zod"
import { AuthorizationChallenge } from "@vindcom/platform-core/auth/authorization-challenge"
import { LocalAuth } from "../local-auth"
import { LocalTokens } from "../local-issuer-tokens"
import { isCommunityClient } from "../community-client-policy"

export namespace ChallengeRequest {
  const FIELD_LIMIT = 4096
  const NO_CONTROL_CHARACTERS = /^[^\u0000-\u001f\u007f]*$/
  const PKCE_CHALLENGE = z
    .string()
    .length(43)
    .regex(/^[A-Za-z0-9_-]+$/)
  const AUTH_SESSION = z
    .string()
    .min(43)
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/)

  const Common = z.object({
    client_id: z.string().min(1).max(256).regex(NO_CONTROL_CHARACTERS),
    response_type: z.literal(AuthorizationChallenge.RESPONSE_TYPE),
    scope: z.string().max(1024).regex(NO_CONTROL_CHARACTERS).optional(),
    code_challenge: PKCE_CHALLENGE,
    code_challenge_method: z.literal(AuthorizationChallenge.CODE_CHALLENGE_METHOD),
  })

  const PasswordStep = Common.extend({
    username: z.string().trim().min(3).max(AuthorizationChallenge.MAX_EMAIL_LENGTH).regex(NO_CONTROL_CHARACTERS),
    password: z
      .string()
      .min(1)
      .max(LocalAuth.MAX_PASSWORD_INPUT_LENGTH)
      .regex(/^[^\u0000]*$/),
  }).strict()

  const ChangeStep = Common.extend({
    auth_session: AUTH_SESSION,
    new_password: z
      .string()
      .min(1)
      .max(LocalAuth.MAX_PASSWORD_INPUT_LENGTH)
      .regex(/^[^\u0000]*$/),
  }).strict()

  type Base = { readonly clientId: string; readonly scope: string; readonly codeChallenge: string }

  export type Valid =
    | (Base & { readonly kind: "password"; readonly username: string; readonly password: string })
    | (Base & { readonly kind: "password_change"; readonly authSession: string; readonly newPassword: string })

  export type Parsed =
    | { readonly kind: "valid"; readonly request: Valid }
    | { readonly kind: "error"; readonly error: "invalid_request" | "invalid_client" | "invalid_scope" }

  const FORM_CONTENT_TYPE = "application/x-www-form-urlencoded"

  export function isForm(request: Request): boolean {
    const contentType = request.headers.get("content-type") ?? ""
    return contentType.split(";")[0]?.trim().toLowerCase() === FORM_CONTENT_TYPE
  }

  function fields(form: FormData): Record<string, string> | null {
    const entries = [...form.entries()]
    const names = entries.map(([name]) => name)
    if (new Set(names).size !== names.length) return null
    if (entries.some(([, value]) => typeof value !== "string" || value.length > FIELD_LIMIT)) return null
    return Object.fromEntries(entries.map(([name, value]) => [name, String(value)]))
  }

  export function parse(form: FormData): Parsed {
    const raw = fields(form)
    if (!raw) return { kind: "error", error: "invalid_request" }
    const clientId = raw.client_id ?? ""
    if (!isCommunityClient(clientId)) return { kind: "error", error: "invalid_client" }
    const scope = LocalTokens.normaliseScope(raw.scope)
    if (scope === null) return { kind: "error", error: "invalid_scope" }
    if ("auth_session" in raw) {
      const change = ChangeStep.safeParse(raw)
      if (!change.success) return { kind: "error", error: "invalid_request" }
      return {
        kind: "valid",
        request: {
          kind: "password_change",
          clientId,
          scope,
          codeChallenge: change.data.code_challenge,
          authSession: change.data.auth_session,
          newPassword: change.data.new_password,
        },
      }
    }
    const password = PasswordStep.safeParse(raw)
    if (!password.success) return { kind: "error", error: "invalid_request" }
    return {
      kind: "valid",
      request: {
        kind: "password",
        clientId,
        scope,
        codeChallenge: password.data.code_challenge,
        username: password.data.username,
        password: password.data.password,
      },
    }
  }
}
