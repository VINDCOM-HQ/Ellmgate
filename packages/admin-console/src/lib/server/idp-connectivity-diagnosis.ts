import { z } from "zod"
import { UrlValidation } from "@vindcom/platform-core/security/url-validation"
import {
  OIDC_DISCOVERY_HTTP_ERROR_NAME,
  OIDC_DISCOVERY_REJECTED_ERROR_NAME,
  OIDC_LOGIN_ERROR_CODES,
  OIDC_LOGIN_ERROR_NAME,
} from "@vindcom/enterprise-core/auth/oidc-error-codes"

export const IdpTestFailureCode = z.enum([
  "provider_not_configured",
  "invalid_url",
  "https_required",
  "blocked_target",
  "too_many_redirects",
  "timeout",
  "dns_failure",
  "connection_refused",
  "discovery_unreachable",
  "tls_error",
  "http_status",
  "invalid_discovery_document",
  "invalid_issuer",
  "unknown",
])

export type IdpTestFailureCode = z.infer<typeof IdpTestFailureCode>

export interface IdpTestFailure {
  readonly code: IdpTestFailureCode
  readonly message: string
  readonly status?: number
}

const MESSAGES: Readonly<Record<IdpTestFailureCode, string>> = {
  provider_not_configured: "The provider settings are incomplete. Check the provider, client ID and tenant or domain.",
  invalid_url: "The discovery URL is not a valid URL.",
  https_required: "The discovery URL must use HTTPS.",
  blocked_target: "The discovery URL points to an internal, private or metadata address, which is not allowed.",
  too_many_redirects: "The discovery endpoint redirected too many times.",
  timeout: "The discovery endpoint did not respond in time.",
  dns_failure: "The discovery host name could not be resolved.",
  connection_refused: "The discovery host refused the connection.",
  discovery_unreachable: "The discovery endpoint could not be reached.",
  tls_error: "The discovery endpoint's TLS certificate could not be verified.",
  http_status: "The discovery endpoint returned an HTTP error status.",
  invalid_discovery_document: "The discovery endpoint did not return a valid OpenID Connect discovery document.",
  invalid_issuer: "The discovery document has a missing or invalid issuer.",
  unknown: "The identity provider test failed. Check the server log for this request ID.",
}

const OUTBOUND_URL_FAILURES: Readonly<Record<UrlValidation.OutboundUrlErrorReason, IdpTestFailureCode>> = {
  invalid_url: "invalid_url",
  https_required: "https_required",
  internal_host: "blocked_target",
  private_ipv4: "blocked_target",
  private_ipv6: "blocked_target",
  too_many_redirects: "too_many_redirects",
  redirect_failed: "too_many_redirects",
}

const TIMEOUT_CODES = new Set(["ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "ConnectionTimeout"])
const DNS_CODES = new Set(["ENOTFOUND", "EAI_AGAIN", "EAI_NONAME", "DNSException"])
const REFUSED_CODES = new Set(["ECONNREFUSED", "ConnectionRefused"])
const UNREACHABLE_CODES = new Set([
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "UND_ERR_SOCKET",
  "ConnectionClosed",
  "FailedToOpenSocket",
])
const TLS_CODE = /CERT|TLS|SSL|HOSTNAME_MISMATCH|HandshakeFail/i
const MAX_CHAIN = 5

type Fields = Readonly<Record<string, unknown>>

function fieldsOf(value: unknown): Fields | undefined {
  return value !== null && typeof value === "object" ? (value as Fields) : undefined
}

function chainOf(error: unknown): Fields[] {
  const chain: Fields[] = []
  let current = fieldsOf(error)
  while (current && chain.length < MAX_CHAIN && !chain.includes(current)) {
    chain.push(current)
    current = fieldsOf(current.cause)
  }
  return chain
}

function text(fields: Fields, key: string): string | undefined {
  const value = fields[key]
  return typeof value === "string" ? value : undefined
}

function httpStatus(fields: Fields): number | undefined {
  const status = fields.status
  return typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined
}

function fromCode(code: string): IdpTestFailureCode | undefined {
  if (TIMEOUT_CODES.has(code)) return "timeout"
  if (DNS_CODES.has(code)) return "dns_failure"
  if (REFUSED_CODES.has(code)) return "connection_refused"
  if (UNREACHABLE_CODES.has(code)) return "discovery_unreachable"
  if (TLS_CODE.test(code)) return "tls_error"
  return undefined
}

function fromValidationIssues(fields: Fields): IdpTestFailureCode | undefined {
  if (text(fields, "name") !== "ZodError" || !Array.isArray(fields.issues)) return undefined
  const issuerIssue = fields.issues.some((issue: unknown) => {
    const path = fieldsOf(issue)?.path
    return Array.isArray(path) && path[0] === "issuer"
  })
  return issuerIssue ? "invalid_issuer" : "invalid_discovery_document"
}

function discoveryRejection(reason: string | undefined): IdpTestFailureCode {
  return reason === "issuer_mismatch" || reason === "templated_issuer" ? "invalid_issuer" : "invalid_discovery_document"
}

function classify(fields: Fields): IdpTestFailure | undefined {
  if (fields instanceof UrlValidation.OutboundUrlError) return failure(OUTBOUND_URL_FAILURES[fields.reason])
  const name = text(fields, "name")
  if (name === UrlValidation.OUTBOUND_URL_ERROR_NAME) {
    return UrlValidation.isOutboundUrlErrorReason(fields.reason)
      ? failure(OUTBOUND_URL_FAILURES[fields.reason])
      : undefined
  }
  if (name === OIDC_LOGIN_ERROR_NAME && text(fields, "code") === OIDC_LOGIN_ERROR_CODES.providerNotConfigured) {
    return failure("provider_not_configured")
  }
  if (name === OIDC_DISCOVERY_HTTP_ERROR_NAME) {
    const status = httpStatus(fields)
    return status === undefined ? undefined : { ...failure("http_status"), status }
  }
  if (name === OIDC_DISCOVERY_REJECTED_ERROR_NAME) return failure(discoveryRejection(text(fields, "reason")))
  if (name === "TimeoutError" || name === "AbortError") return failure("timeout")
  const validation = fromValidationIssues(fields)
  if (validation) return failure(validation)
  if (name === "SyntaxError") return failure("invalid_discovery_document")
  const code = text(fields, "code")
  const fromErrorCode = code ? fromCode(code) : undefined
  return fromErrorCode ? failure(fromErrorCode) : undefined
}

function failure(code: IdpTestFailureCode): IdpTestFailure {
  return { code, message: MESSAGES[code] }
}

export function diagnoseIdpTestFailure(error: unknown): IdpTestFailure {
  try {
    const chain = chainOf(error)
    const classified = chain.map(classify).find((result): result is IdpTestFailure => result !== undefined)
    if (classified) return classified
    const isFetchFailure = chain.some((fields) => text(fields, "name") === "TypeError")
    return failure(isFetchFailure ? "discovery_unreachable" : "unknown")
  } catch {
    return failure("unknown")
  }
}
