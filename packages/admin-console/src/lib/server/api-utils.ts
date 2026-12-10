import { z } from "zod"

import { ApiError, issuesValidationError, validationError } from "@vindcom/platform-core/http/api-error"
import { errorResponse, genericMessage, isErrorCode, type ErrorInit } from "@vindcom/platform-core/http/error-body"
import { currentRequestId } from "./request-correlation"
import { logger } from "./server-logger"
export { ApiError, issuesValidationError, validationError }

export function apiErrorResponse(init: ErrorInit, headers?: HeadersInit): Response {
  return errorResponse({ ...init, requestId: init.requestId ?? currentRequestId() }, headers)
}

export const NO_STORE_HEADERS: Readonly<Record<string, string>> = { "Cache-Control": "no-store" }

export function createdLocation(request: Request, id: string): string {
  return `${new URL(request.url).pathname.replace(/\/+$/, "")}/${encodeURIComponent(id)}`
}

export function createdResponse(
  request: Request,
  id: string,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
): Response {
  return Response.json(body, { status: 201, headers: { ...headers, Location: createdLocation(request, id) } })
}

export function apiError(message: string, status: number, code?: string): Response {
  return apiErrorResponse({ status, message, code })
}

function isJsonContentType(header: string | null): boolean {
  const mediaType = (header ?? "").split(";")[0]?.trim().toLowerCase()
  return mediaType === "application/json"
}

const PAYLOAD_TOO_LARGE = 413

const BodyLimitRefusal = z.object({ status: z.literal(PAYLOAD_TOO_LARGE) })

export function isBodyLimitRefusal(error: unknown): boolean {
  if (!(error instanceof Error) || error instanceof ApiError) return false
  return BodyLimitRefusal.safeParse({ status: Reflect.get(error, "status") }).success
}

function payloadTooLarge(): ApiError {
  return new ApiError(PAYLOAD_TOO_LARGE, genericMessage(PAYLOAD_TOO_LARGE), "payload_too_large")
}

async function readBodyText(request: Request): Promise<string> {
  try {
    return await request.text()
  } catch (error) {
    if (isBodyLimitRefusal(error)) throw payloadTooLarge()
    throw error
  }
}

export async function parseBody<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown
  const text = await readBodyText(request)
  if (text.trim() === "") {
    raw = {}
  } else {
    if (!isJsonContentType(request.headers.get("content-type"))) {
      throw new ApiError(415, "Content-Type must be application/json", "unsupported_media_type")
    }
    try {
      raw = JSON.parse(text)
    } catch {
      throw validationError("", "The request body is not valid JSON")
    }
  }
  return parseInput(schema, raw)
}

export function parseInput<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw)
  if (!result.success) throw issuesValidationError(result.error)
  return result.data
}

export async function computeETag(data: unknown): Promise<string> {
  const str = JSON.stringify(data)
  const encoded = new TextEncoder().encode(str)
  const hashBuffer = await crypto.subtle.digest("SHA-256", encoded)
  const hex = Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
  return `"${hex.slice(0, 16)}"`
}

const INTERNAL_ERROR_MESSAGE = "Internal server error"

export function handleError(e: unknown): Response {
  if (isBodyLimitRefusal(e)) return handleError(payloadTooLarge())
  if (!(e instanceof ApiError) || e.status === 500) {
    logger.error("unhandled api error", { error: e })
    return apiErrorResponse({ status: 500, code: "internal_error", message: INTERNAL_ERROR_MESSAGE })
  }
  if (e.status > 500) {
    logger.error("api server error", { error: e, status: e.status })
  }
  const messageIsCode = isErrorCode(e.message)
  return apiErrorResponse(
    {
      status: e.status,
      code: e.code ?? (messageIsCode ? e.message : undefined),
      message: messageIsCode ? genericMessage(e.status) : e.message,
      details: e.details,
      retryAfterSeconds: e.retryAfterSeconds,
    },
    senderConstraintChallenge(e),
  )
}

const SENDER_CONSTRAINT_CODES = new Set(["invalid_token", "invalid_dpop_proof"])
const DPOP_ALGORITHMS = "EdDSA"

function senderConstraintChallenge(e: ApiError): HeadersInit | undefined {
  if (e.status !== 401 || !e.code || !SENDER_CONSTRAINT_CODES.has(e.code)) return undefined
  return { "WWW-Authenticate": `DPoP error="${e.code}", algs="${DPOP_ALGORITHMS}"` }
}

const PG_UNDEFINED_TABLE = "42P01"
const PG_UNDEFINED_COLUMN = "42703"

export function isTableMissing(e: unknown): boolean {
  let current: unknown = e
  while (current && typeof current === "object") {
    const code = (current as Record<string, unknown>).code
    if (typeof code === "string" && (code === PG_UNDEFINED_TABLE || code === PG_UNDEFINED_COLUMN)) {
      return true
    }
    current = (current as Record<string, unknown>).cause
  }
  return false
}

export function isUndefinedTable(e: unknown): boolean {
  let current: unknown = e
  while (current && typeof current === "object") {
    if ((current as Record<string, unknown>).code === PG_UNDEFINED_TABLE) return true
    current = (current as Record<string, unknown>).cause
  }
  return false
}

export function missingTableFallback<T>(fallback: T): (e: unknown) => T {
  return (e: unknown): T => {
    if (isUndefinedTable(e)) return fallback
    throw e
  }
}

export function safeTableFallback<T>(fallback: T): (e: unknown) => T {
  return (e: unknown): T => {
    if (isTableMissing(e)) return fallback
    throw e
  }
}
