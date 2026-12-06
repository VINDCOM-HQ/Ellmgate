import z from "zod"
import { CommunityToken } from "./community-token"

export namespace IdpRefusal {
  export const Verdict = z.enum(["idp_refused", "other"])
  export type Verdict = z.infer<typeof Verdict>
  export const Source = z.enum(["enterprise", "community"])
  export type Source = z.infer<typeof Source>

  export type TokenResponse = { readonly status: number | null; readonly body: string | null }

  export const ConsoleReason = z.enum(["account_refused", "password_change_required"])
  export type ConsoleReason = z.infer<typeof ConsoleReason>
  export const CONSOLE_REFUSAL_ERROR = "access_denied"
  const CONSOLE_REASON_TEXT: Readonly<Record<ConsoleReason, string>> = {
    account_refused: "The account is disabled, suspended or deleted.",
    password_change_required: "The account must set a new password before it can sign in.",
  }

  export function consoleReasonText(reason: ConsoleReason): string {
    return CONSOLE_REASON_TEXT[reason]
  }
  export const MAX_BODY_LENGTH = 16 * 1024
  const MAX_DESCRIPTION_LENGTH = 4 * 1024
  const MAX_LABEL_LENGTH = 64
  const REFUSAL_STATUSES = new Set([400, 401])
  const INTERACTION_ERRORS = new Set(["interaction_required", "consent_required", "login_required"])
  const REFUSAL_CODES = new Set(["50105", "50057", "50034", "700016"])
  const ERROR_CODE = /^[a-z_]{1,64}$/
  const ENTRA_CODE = /(?<![A-Za-z0-9])AADSTS(\d+)(?!\d)/g
  const STATUS = /^\d{3}$/
  const MARKER = " failed"

  export const TOKEN_ENDPOINT_REJECTED_NAME = "OidcTokenEndpointRejected"

  const TokenEndpointRejection = z.object({
    name: z.literal(TOKEN_ENDPOINT_REJECTED_NAME),
    status: z.number().int(),
    body: z.string(),
  })

  const TokenError = z.object({
    error: z.string(),
    error_description: z.string().max(MAX_DESCRIPTION_LENGTH).optional(),
    reason: z.string().max(MAX_LABEL_LENGTH).optional(),
  })

  function entraCodes(description: string | undefined): string[] {
    if (!description) return []
    return Array.from(description.matchAll(ENTRA_CODE), (match) => match[1] ?? "")
  }

  function parse(body: string): z.infer<typeof TokenError> | null {
    if (body.length > MAX_BODY_LENGTH) return null
    try {
      const parsed = TokenError.safeParse(JSON.parse(body))
      return parsed.success && ERROR_CODE.test(parsed.data.error) ? parsed.data : null
    } catch {
      return null
    }
  }

  function consoleRefusal(error: z.infer<typeof TokenError>): boolean {
    return error.error === CONSOLE_REFUSAL_ERROR && error.reason === ConsoleReason.enum.account_refused
  }

  function enterpriseRefusal(error: z.infer<typeof TokenError>): boolean {
    return entraCodes(error.error_description).some((code) => REFUSAL_CODES.has(code))
  }

  export function classify(source: Source, response: TokenResponse): Verdict {
    if (response.status === null || !REFUSAL_STATUSES.has(response.status) || response.body === null) return "other"
    const error = parse(response.body)
    if (!error || INTERACTION_ERRORS.has(error.error)) return "other"
    const refused = source === "enterprise" ? enterpriseRefusal(error) : consoleRefusal(error)
    return refused ? "idp_refused" : "other"
  }

  function classifyCommunity(rejected: CommunityToken.RefreshRejected): Verdict {
    if (!REFUSAL_STATUSES.has(rejected.status) || rejected.error === null) return "other"
    if (INTERACTION_ERRORS.has(rejected.error)) return "other"
    return consoleRefusal({ error: rejected.error, reason: rejected.reason ?? undefined }) ? "idp_refused" : "other"
  }

  function statusAndBody(rest: string): TokenResponse | null {
    if (rest.startsWith(" (")) {
      const close = rest.indexOf("): ")
      const status = close < 0 ? "" : rest.slice(2, close)
      return STATUS.test(status) ? { status: Number(status), body: rest.slice(close + 3) } : null
    }
    if (rest.startsWith(": ")) {
      const dash = rest.indexOf(" - ")
      const status = dash < 0 ? "" : rest.slice(2, dash)
      return STATUS.test(status) ? { status: Number(status), body: rest.slice(dash + 3) } : null
    }
    return null
  }

  export function classifyMessage(source: Source, message: string): Verdict {
    const marker = message.indexOf(MARKER)
    const label = marker < 0 ? "" : message.slice(0, marker)
    if (label.length === 0 || label.length > MAX_LABEL_LENGTH || label.includes("\n")) return "other"
    const response = statusAndBody(message.slice(marker + MARKER.length))
    return response ? classify(source, response) : "other"
  }

  export function classifyError(source: Source, error: unknown): Verdict {
    if (error instanceof CommunityToken.RefreshRejected) {
      return source === "community" ? classifyCommunity(error) : "other"
    }
    const rejection = TokenEndpointRejection.safeParse(error)
    if (rejection.success) return classify(source, rejection.data)
    if (source === "community") return "other"
    if (typeof error === "string") return classifyMessage("enterprise", error)
    if (error instanceof Error) return classifyMessage("enterprise", error.message)
    return "other"
  }
}
