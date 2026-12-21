import { requireHttpTransport } from "@vindcom/platform-core/http/transport-policy"
import z from "zod"
import { readCappedText } from "@vindcom/platform-core/http/capped-body"
import { OIDC_USER_AGENT } from "./user-agent"

export namespace OidcTokenEndpoint {
  export const DEFAULT_EXPIRES_IN_SECS = 3600
  export const MAX_BODY_BYTES = 16 * 1024
  export const REJECTED_ERROR_NAME = "OidcTokenEndpointRejected"
  export const INVALID_RESPONSE_ERROR_NAME = "OidcTokenResponseInvalid"
  const DEFAULT_TIMEOUT_MS = 30_000
  const ERROR_CODE = /^[a-z_]{1,64}$/

  export const TokenResponse = z.object({
    access_token: z.string().min(1),
    token_type: z.string().min(1).optional(),
    refresh_token: z.string().min(1).optional(),
    id_token: z.string().min(1).optional(),
    expires_in: z.number().int().positive().optional(),
    scope: z.string().optional(),
  })
  export type TokenResponse = z.infer<typeof TokenResponse>

  const ErrorBody = z.object({ error: z.string() })

  export class TokenEndpointRejected extends Error {
    readonly status: number
    readonly error: string | null
    readonly body: string
    constructor(label: string, status: number, body: string) {
      const code = errorCodeOf(body)
      super(`${label} failed: ${status}${code ? ` ${code}` : ""}`)
      this.name = REJECTED_ERROR_NAME
      this.status = status
      this.error = code
      this.body = body
    }
  }

  export class TokenResponseInvalid extends Error {
    constructor(label: string) {
      super(`${label} returned an unusable token response`)
      this.name = INVALID_RESPONSE_ERROR_NAME
    }
  }

  function jsonOf(text: string): unknown {
    try {
      return JSON.parse(text)
    } catch {
      return undefined
    }
  }

  function errorCodeOf(body: string): string | null {
    const parsed = ErrorBody.safeParse(jsonOf(body))
    return parsed.success && ERROR_CODE.test(parsed.data.error) ? parsed.data.error : null
  }

  function readCapped(response: Response): Promise<string | null> {
    return readCappedText(response, MAX_BODY_BYTES)
  }

  function parsedReply<T extends z.ZodType>(text: string | null, label: string, schema: T): z.infer<T> {
    const parsed = text === null ? null : schema.safeParse(jsonOf(text))
    if (!parsed?.success) throw new TokenResponseInvalid(label)
    return parsed.data
  }

  export type Request = {
    readonly endpoint: string
    readonly params: URLSearchParams
    readonly label: string
    readonly timeoutMs?: number
  }

  export async function post(request: Request): Promise<TokenResponse> {
    return postFor(request, TokenResponse)
  }

  export async function postFor<T extends z.ZodType>(request: Request, schema: T): Promise<z.infer<T>> {
    requireHttpTransport(request.endpoint)
    const response = await fetch(request.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        "User-Agent": OIDC_USER_AGENT,
      },
      body: request.params.toString(),
      redirect: "error",
      signal: AbortSignal.timeout(request.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    })
    const text = await readCapped(response)
    if (!response.ok) throw new TokenEndpointRejected(request.label, response.status, text ?? "")
    return parsedReply(text, request.label, schema)
  }

  export function expiresAtMs(token: TokenResponse, nowMs: number): number {
    return nowMs + (token.expires_in ?? DEFAULT_EXPIRES_IN_SECS) * 1000
  }
}
