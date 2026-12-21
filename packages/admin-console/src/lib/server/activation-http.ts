import { requireHttpTransport } from "@vindcom/platform-core/http/transport-policy"
import { z } from "zod"
import { errorBody, type ErrorBody } from "@vindcom/platform-core/http/error-body"
import { cappedRetryAfterMs } from "@vindcom/platform-core/api/retry-policy"
import { UrlValidation } from "@vindcom/platform-core/security/url-validation"
import { consoleUserAgent } from "#lib/server/console-user-agent.ts"
import { houseHeaders } from "#lib/server/request-correlation.ts"
import {
  activationServerErrorText,
  hasActivationServerErrorCode,
  isRefusalOnMerits,
  readActivationServerErrorCode,
  type ActivationServerErrorCode,
} from "#lib/server/activation-error-codes.ts"

const DEV_HTTP_HOSTS = new Set(["localhost", "127.0.0.1"])

export const ACTIVATION_REQUEST_TIMEOUT_MS = 30_000

type SystemError = Error & { code?: string; cause?: unknown }

export class ActivationContractError extends Error {
  readonly endpoint: string

  constructor(endpoint: string) {
    super(`Activation server returned an unexpected response from ${endpoint}`)
    this.name = "ActivationContractError"
    this.endpoint = endpoint
  }
}

export type ActivationErrorCode =
  | "activation_rejected"
  | "activation_unauthorized"
  | "activation_blocked"
  | "activation_not_found"
  | "activation_conflict"
  | "activation_rate_limited"
  | "activation_unavailable"

const ACTIVATION_ERROR_MESSAGES: Readonly<Record<ActivationErrorCode, string>> = {
  activation_rejected: "The activation server rejected the licence request. Check the licence key and try again.",
  activation_unauthorized: "The activation server did not accept this deployment's credentials.",
  activation_blocked:
    "A firewall or proxy between this console and the activation server blocked this request. Check that any outbound proxy allows activation.ellmgate.ai, and contact VINDCOM support if it keeps happening.",
  activation_not_found: "The activation server does not recognise this licence key.",
  activation_conflict: "This licence key is already bound to another deployment.",
  activation_rate_limited: "The activation server is limiting requests. Try again later.",
  activation_unavailable: "The activation server is unavailable. Try again later.",
}

const ACTIVATION_REPLY_STATUS: Readonly<Record<ActivationErrorCode, number>> = {
  activation_rejected: 422,
  activation_unauthorized: 502,
  activation_blocked: 502,
  activation_not_found: 422,
  activation_conflict: 409,
  activation_rate_limited: 429,
  activation_unavailable: 502,
}

const DEFAULT_RATE_LIMIT_RETRY_SECONDS = 60

const SERVER_ERROR_STATUS = 500

const FORBIDDEN_STATUS = 403

export function activationErrorCode(
  status: number,
  upstreamCode: ActivationServerErrorCode | null = null,
  tagged: boolean = upstreamCode !== null,
): ActivationErrorCode {
  if (upstreamCode !== null && status < SERVER_ERROR_STATUS && isRefusalOnMerits(upstreamCode)) {
    return "activation_rejected"
  }
  if (status === FORBIDDEN_STATUS && !tagged) return "activation_blocked"
  return activationErrorCodeForStatus(status)
}

function activationErrorCodeForStatus(status: number): ActivationErrorCode {
  if (status === 401 || status === FORBIDDEN_STATUS) return "activation_unauthorized"
  if (status === 404) return "activation_not_found"
  if (status === 409) return "activation_conflict"
  if (status === 429) return "activation_rate_limited"
  if (status >= SERVER_ERROR_STATUS) return "activation_unavailable"
  return "activation_rejected"
}

export function activationErrorMessage(
  code: ActivationErrorCode,
  upstreamCode: ActivationServerErrorCode | null = null,
): string {
  return activationServerErrorText(upstreamCode) ?? ACTIVATION_ERROR_MESSAGES[code]
}

function retryAfterSeconds(code: ActivationErrorCode, retryAfter: string | null): number | undefined {
  if (code !== "activation_rate_limited") return undefined
  const waitMs = cappedRetryAfterMs(retryAfter, Date.now())
  return waitMs === null ? DEFAULT_RATE_LIMIT_RETRY_SECONDS : Math.ceil(waitMs / 1000)
}

export function activationErrorBody(
  upstreamStatus: number,
  retryAfter: string | null,
  upstreamCode: ActivationServerErrorCode | null = null,
  tagged: boolean = upstreamCode !== null,
): ErrorBody {
  const code = activationErrorCode(upstreamStatus, upstreamCode, tagged)
  return errorBody({
    status: ACTIVATION_REPLY_STATUS[code],
    code,
    message: activationErrorMessage(code, upstreamCode),
    retryAfterSeconds: retryAfterSeconds(code, retryAfter),
  })
}

export class ActivationHttpError extends Error {
  readonly upstreamStatus: number
  readonly upstreamCode: ActivationServerErrorCode | null
  readonly body: ErrorBody

  constructor(
    upstreamStatus: number,
    retryAfter: string | null,
    upstreamCode: ActivationServerErrorCode | null = null,
    tagged: boolean = upstreamCode !== null,
  ) {
    const body = activationErrorBody(upstreamStatus, retryAfter, upstreamCode, tagged)
    super(body.message)
    this.name = "ActivationHttpError"
    this.upstreamStatus = upstreamStatus
    this.upstreamCode = upstreamCode
    this.body = body
  }
}

export type ActivationTransportFailure =
  | "timeout"
  | "dns"
  | "refused"
  | "network"
  | "tls"
  | "invalid_url"
  | "unreachable"

const TRANSPORT_FAILURE_CODES: ReadonlyMap<string, ActivationTransportFailure> = new Map([
  ["ENOTFOUND", "dns"],
  ["EAI_AGAIN", "dns"],
  ["ECONNREFUSED", "refused"],
  ["ETIMEDOUT", "timeout"],
  ["UND_ERR_CONNECT_TIMEOUT", "timeout"],
  ["UND_ERR_HEADERS_TIMEOUT", "timeout"],
  ["UND_ERR_BODY_TIMEOUT", "timeout"],
  ["EHOSTUNREACH", "network"],
  ["ENETUNREACH", "network"],
  ["ENETDOWN", "network"],
  ["EHOSTDOWN", "network"],
  ["ECONNRESET", "network"],
  ["ERR_TLS_CERT_ALTNAME_INVALID", "tls"],
  ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "tls"],
  ["DEPTH_ZERO_SELF_SIGNED_CERT", "tls"],
  ["SELF_SIGNED_CERT_IN_CHAIN", "tls"],
  ["CERT_HAS_EXPIRED", "tls"],
  ["ERR_INVALID_URL", "invalid_url"],
])

const TRANSPORT_FAILURE_TEXT: ReadonlyMap<ActivationTransportFailure, string> = new Map([
  [
    "timeout",
    "The activation server did not respond in time. Check that the URL is correct and the server is reachable.",
  ],
  ["dns", "The activation server's host name could not be resolved. Check that the URL is spelled correctly."],
  [
    "refused",
    "The activation server refused the connection. Check that it is running and that the URL, including the port, is correct.",
  ],
  ["network", "The network could not reach the activation server. Check the network connection and the URL."],
  [
    "tls",
    "The secure connection to the activation server failed because of a certificate error. Check that the URL uses HTTPS with a valid certificate.",
  ],
  ["invalid_url", "The activation server URL is not valid. Enter a complete URL including https://"],
  [
    "unreachable",
    "The activation server could not be reached. Check that the URL is correct and the server is reachable.",
  ],
])

export function activationTransportText(failure: ActivationTransportFailure): string {
  return TRANSPORT_FAILURE_TEXT.get(failure) ?? "The activation server could not be reached."
}

export class ActivationTransportError extends Error {
  readonly failure: ActivationTransportFailure

  constructor(failure: ActivationTransportFailure, options?: ErrorOptions) {
    super(activationTransportText(failure), options)
    this.name = "ActivationTransportError"
    this.failure = failure
  }
}

function causeChain(error: unknown): SystemError[] {
  const chain: SystemError[] = []
  const seen = new Set<unknown>()
  let current: unknown = error
  while (current instanceof Error && !seen.has(current)) {
    seen.add(current)
    const systemError: SystemError = current
    chain.push(systemError)
    current = systemError.cause
  }
  return chain
}

function entryFailure(entry: SystemError): ActivationTransportFailure | null {
  if (entry.name === "TimeoutError" || entry.name === "AbortError") return "timeout"
  if (entry instanceof UrlValidation.OutboundUrlError) return "invalid_url"
  return typeof entry.code === "string" ? (TRANSPORT_FAILURE_CODES.get(entry.code) ?? null) : null
}

export function classifyActivationTransport(error: unknown): ActivationTransportFailure {
  for (const entry of causeChain(error)) {
    const failure = entryFailure(entry)
    if (failure) return failure
  }
  return "unreachable"
}

export function activationRequestHeaders(headers: HeadersInit | undefined): Record<string, string> {
  return {
    ...houseHeaders(),
    ...Object.fromEntries(new Headers(headers).entries()),
    "user-agent": consoleUserAgent("Admin-Console"),
  }
}

export async function fetchActivationServer(
  activationServerUrl: string,
  path: string,
  init: RequestInit,
): Promise<Response> {
  try {
    requireHttpTransport(activationServerUrl)
    return await fetch(`${activationServerUrl}${path}`, {
      ...init,
      redirect: "error",
      headers: activationRequestHeaders(init.headers),
      signal: init.signal ?? AbortSignal.timeout(ACTIVATION_REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    throw new ActivationTransportError(classifyActivationTransport(error), { cause: error })
  }
}

export const ELLMGATE_ACTIVATION_SERVER_URL = "https://activation.ellmgate.ai"

export function resolveActivationServerUrl(): string | null {
  if (process.env.NODE_ENV === "production") return ELLMGATE_ACTIVATION_SERVER_URL
  const override = process.env.ACTIVATION_SERVER_URL?.trim() || ""
  if (override) return override.replace(/\/+$/, "")
  return process.env.NODE_ENV === "test" ? null : ELLMGATE_ACTIVATION_SERVER_URL
}

export function assertActivationServerUrlAllowed(activationServerUrl: string): void {
  let parsed: URL
  try {
    parsed = new URL(activationServerUrl)
  } catch {
    throw new UrlValidation.OutboundUrlError("invalid_url")
  }

  const isDev = process.env.NODE_ENV !== "production"
  if (isDev && parsed.protocol === "http:" && DEV_HTTP_HOSTS.has(parsed.hostname)) {
    return
  }

  if (parsed.protocol !== "https:") {
    throw new UrlValidation.OutboundUrlError("https_required")
  }
}

async function readJson(response: Response): Promise<unknown> {
  return response.json().catch(() => null)
}

const ERROR_MESSAGE_MAX_LENGTH = 500
const ActivationErrorBodySchema = z.object({ error: z.string().min(1) }).passthrough()

export function readActivationErrorMessage(body: unknown): string | null {
  const parsed = ActivationErrorBodySchema.safeParse(body)
  return parsed.success ? parsed.data.error.slice(0, ERROR_MESSAGE_MAX_LENGTH) : null
}

function envelopeData(body: unknown): unknown {
  return typeof body === "object" && body !== null && "data" in body ? body.data : undefined
}

export async function readActivationEnvelope<T>(
  response: Response,
  schema: z.ZodType<T>,
  endpoint: string,
): Promise<T> {
  const parsed = schema.safeParse(envelopeData(await readJson(response)))
  if (!parsed.success) {
    throw new ActivationContractError(endpoint)
  }
  return parsed.data
}

export async function throwActivationHttpError(response: Response): Promise<never> {
  await response.body?.cancel().catch(() => undefined)
  throw new ActivationHttpError(
    response.status,
    response.headers.get("retry-after"),
    readActivationServerErrorCode(response.headers),
    hasActivationServerErrorCode(response.headers),
  )
}
