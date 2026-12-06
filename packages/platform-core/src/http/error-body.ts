import z from "zod"

export const ERROR_CODE_HEADER = "x-ellmgate-error-code"
export const MAX_ERROR_BODY_BYTES = 64 * 1024

const ERROR_CODE = /^[a-z][a-z0-9_]*$/

export const ErrorCode = z.string().regex(ERROR_CODE)

export const ErrorBody = z
  .object({
    code: ErrorCode,
    message: z.string().min(1),
    status: z.number().int().min(400).max(599),
    details: z.record(z.string(), z.unknown()).optional(),
    retryAfterSeconds: z.number().int().min(0).optional(),
    requestId: z.string().min(1).optional(),
  })
  .strict()
  .meta({ ref: "ErrorBody" })

export type ErrorBody = z.infer<typeof ErrorBody>

export const ErrorResponse = z.object({ error: ErrorBody }).strict().meta({ ref: "ErrorResponse" })

export type ErrorResponse = z.infer<typeof ErrorResponse>

export const ValidationIssue = z.object({ path: z.string(), message: z.string() }).strict()

export type ValidationIssue = z.infer<typeof ValidationIssue>

const GENERIC: Readonly<Record<number, { code: string; message: string }>> = {
  401: { code: "unauthorized", message: "Authentication is required" },
  403: { code: "forbidden", message: "This request is not allowed" },
  404: { code: "not_found", message: "Not found" },
  405: { code: "method_not_allowed", message: "This method is not allowed here" },
  409: { code: "conflict", message: "The request conflicts with the current state" },
  412: { code: "precondition_failed", message: "The resource changed since it was read" },
  413: { code: "payload_too_large", message: "The request body is too large" },
  415: { code: "unsupported_media_type", message: "Send a JSON body" },
  422: { code: "unprocessable", message: "The request could not be processed" },
  429: { code: "rate_limited", message: "Too many requests. Try again shortly" },
  502: { code: "upstream_failed", message: "An upstream service answered badly" },
  503: { code: "service_unavailable", message: "The service is unavailable. Try again shortly" },
  504: { code: "upstream_timeout", message: "An upstream service did not answer in time" },
}

const SERVER_FALLBACK = { code: "internal_error", message: "Internal server error" }
const CLIENT_FALLBACK = { code: "invalid_request", message: "The request is not valid" }

function generic(status: number): { code: string; message: string } {
  return GENERIC[status] ?? (status >= 500 ? SERVER_FALLBACK : CLIENT_FALLBACK)
}

export function genericCode(status: number): string {
  return generic(status).code
}

export function genericMessage(status: number): string {
  return generic(status).message
}

export function isErrorCode(code: unknown): code is string {
  return typeof code === "string" && ERROR_CODE.test(code)
}

export interface ErrorInit {
  readonly status: number
  readonly code?: string
  readonly message?: string
  readonly details?: Readonly<Record<string, unknown>>
  readonly retryAfterSeconds?: number
  readonly requestId?: string | null
}

function errorStatus(status: number): number {
  return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500
}

export function errorBody(init: ErrorInit): ErrorBody {
  const status = errorStatus(init.status)
  const code = isErrorCode(init.code) ? init.code : genericCode(status)
  const message = init.message && init.message.length > 0 ? init.message : genericMessage(status)
  return {
    code,
    message,
    status,
    ...(init.details ? { details: { ...init.details } } : {}),
    ...(init.retryAfterSeconds !== undefined && Number.isInteger(init.retryAfterSeconds) && init.retryAfterSeconds >= 0
      ? { retryAfterSeconds: init.retryAfterSeconds }
      : {}),
    ...(init.requestId ? { requestId: init.requestId } : {}),
  }
}

export function errorEnvelope(init: ErrorInit): ErrorResponse {
  return { error: errorBody(init) }
}

type HeaderSource = ConstructorParameters<typeof Headers>[0]

export function errorHeaders(body: ErrorBody, extra?: HeaderSource): Headers {
  const headers = new Headers(extra)
  headers.set("content-type", "application/json")
  headers.set("cache-control", "no-store")
  headers.set(ERROR_CODE_HEADER, body.code)
  if (body.retryAfterSeconds !== undefined) headers.set("retry-after", String(body.retryAfterSeconds))
  return headers
}

export function errorResponse(init: ErrorInit, extraHeaders?: HeaderSource): Response {
  const envelope = errorEnvelope(init)
  return new Response(JSON.stringify(envelope), {
    status: envelope.error.status,
    headers: errorHeaders(envelope.error, extraHeaders),
  })
}

export function parseErrorResponse(payload: unknown): ErrorResponse | null {
  const parsed = ErrorResponse.safeParse(payload)
  return parsed.success ? parsed.data : null
}

export function parseErrorText(text: string): ErrorResponse | null {
  if (text.length === 0 || text.length > MAX_ERROR_BODY_BYTES) return null
  try {
    return parseErrorResponse(JSON.parse(text))
  } catch {
    return null
  }
}

export async function readErrorResponse(response: Response): Promise<ErrorResponse | null> {
  const text = await response.text().catch(() => "")
  return parseErrorText(text)
}

const ISSUE_TEXT_LIMIT = 3

function issueText(details: ErrorBody["details"]): string | null {
  const parsed = z.array(ValidationIssue).safeParse(details?.issues)
  if (!parsed.success || parsed.data.length === 0) return null
  return parsed.data
    .slice(0, ISSUE_TEXT_LIMIT)
    .map((issue) => (issue.path ? `${issue.path}: ${issue.message}` : issue.message))
    .join("; ")
}

export function errorMessageOf(payload: unknown, fallback: string): string {
  const envelope = parseErrorResponse(payload)
  if (!envelope) return fallback
  return issueText(envelope.error.details) ?? envelope.error.message
}

export function errorDetailsOf(payload: unknown): Readonly<Record<string, unknown>> {
  return parseErrorResponse(payload)?.error.details ?? {}
}

export function errorCodeOf(payload: unknown, header?: string | null): string | null {
  const fromHeader = header?.trim()
  if (isErrorCode(fromHeader)) return fromHeader
  return parseErrorResponse(payload)?.error.code ?? null
}
