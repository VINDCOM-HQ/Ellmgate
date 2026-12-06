import z from "zod"
import { OidcTokenEndpoint } from "./token-endpoint"

export namespace TokenExchange {
  export const GRANT_TYPE = "urn:ietf:params:oauth:grant-type:token-exchange"
  export const ID_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:id_token"
  export const ACCESS_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:access_token"
  const TIMEOUT_MS = 15_000

  export const Reply = z.object({
    access_token: z.string().min(1),
    issued_token_type: z.literal(ACCESS_TOKEN_TYPE),
    token_type: z.string().regex(/^bearer$/i),
    expires_in: z.number().int().positive(),
    scope: z.string().optional(),
  })

  export type Input = {
    readonly tokenEndpoint: string
    readonly clientId: string
    readonly subjectToken: string
  }

  export type Issued = { readonly accessToken: string; readonly expiresAt: number }

  export function form(input: Input): URLSearchParams {
    return new URLSearchParams({
      grant_type: GRANT_TYPE,
      client_id: input.clientId,
      subject_token: input.subjectToken,
      subject_token_type: ID_TOKEN_TYPE,
      requested_token_type: ACCESS_TOKEN_TYPE,
    })
  }

  export async function exchange(input: Input): Promise<Issued> {
    const reply = await OidcTokenEndpoint.postFor(
      { endpoint: input.tokenEndpoint, params: form(input), label: "Token exchange", timeoutMs: TIMEOUT_MS },
      Reply,
    )
    return { accessToken: reply.access_token, expiresAt: Date.now() + reply.expires_in * 1000 }
  }
}
