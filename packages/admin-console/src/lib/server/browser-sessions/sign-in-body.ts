import { z } from "zod"
import { LocalAuth } from "#lib/server/local-auth.ts"
import { BrowserSessionPaths } from "#lib/browser-session-paths.ts"

export namespace SignInBody {
  export const Password = z.strictObject({
    grant: z.literal("password"),
    email: z.string().min(3).max(320),
    password: z.string().min(1).max(LocalAuth.MAX_PASSWORD_INPUT_LENGTH),
  })
  export type Password = z.infer<typeof Password>

  export const AuthorizationCode = z.strictObject({
    grant: z.literal("authorization_code"),
    code: z.string().min(1).max(4096),
    codeVerifier: z.string().min(43).max(128).optional(),
    nonce: z.string().min(22).max(128),
  })
  export type AuthorizationCode = z.infer<typeof AuthorizationCode>

  export const Schema = z.discriminatedUnion("grant", [Password, AuthorizationCode])
  export type Value = z.infer<typeof Schema>
}

export function signedInResponse(passwordChangeRequired: boolean): Response {
  return Response.json(
    { data: { passwordChangeRequired } },
    { status: 201, headers: { Location: BrowserSessionPaths.CURRENT, "Cache-Control": "no-store" } },
  )
}
