import { zTimestamp } from "@ellmgate-ai/sdk/engine-zod"
import { refusalOf as envelopeRefusal } from "../panel/engine-v1"
import { asRecord, ownField, stringField } from "./wire-record"

export interface McpLaunchGrant {
  readonly serverName: string
  readonly launchUrl: string
  readonly expiresAtMs: number
}

export interface McpAuthorisationRefusal {
  readonly code: string
  readonly message: string
}

export type McpAuthorisationOutcome =
  | { readonly ok: true; readonly grant: McpLaunchGrant }
  | { readonly ok: false; readonly refusal: McpAuthorisationRefusal }

export const ENGINE_UNREACHABLE_CODE = "mcp_engine_unreachable"
export const LAUNCH_UNUSABLE_CODE = "mcp_launch_unusable"

const MAX_LAUNCH_URL_BYTES = 2048
const MAX_ENGINE_TEXT_LENGTH = 240
const FORBIDDEN_URL_CHARACTERS = /[\s\u0000-\u001f\u007f]/
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]+/g
const CODE_SHAPE = /^[a-z0-9_]{1,64}$/
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"])

const LAUNCH_UNUSABLE_MESSAGE =
  "Ellmgate would not open the sign-in link it was given, because it is not a usable one-time https link. Use Authorise again, and report it if this keeps happening."
const ENGINE_UNREACHABLE_MESSAGE =
  "The Ellmgate engine did not answer, so sign-in could not be started. Your local file, search and shell tools are unaffected."

const REFUSAL_MESSAGES: ReadonlyMap<string, string> = new Map(
  Object.entries({
    mcp_policy_stale:
      "Ellmgate has no current MCP policy, so it cannot say which servers need authorisation. Refresh the MCP Servers view: its banner says why. Then use Authorise again.",
    mcp_server_unknown:
      "No MCP server by that name is offered to you. Refresh the MCP Servers view to see the current list.",
    mcp_server_not_pending:
      "This server does not need your authorisation. Its row has been re-checked and now shows its real state.",
    mcp_gateway_unreachable:
      "The gateway could not be reached, so sign-in could not be started. This is the gateway, not the service you are signing in to. Check your connection, then use Authorise again.",
    mcp_gateway_unauthenticated:
      "Your Ellmgate session is no longer valid. Sign in to Ellmgate again, then use Authorise.",
    mcp_authorization_unconfigured:
      "Per-user sign-in is not set up for this server, so there is nothing to sign in to. Ask your administrator to configure it.",
    mcp_authorization_denied: "You are not permitted to authorise this server. Ask your administrator for access.",
    mcp_authorization_rate_limited:
      "Too many authorisation attempts in the last minute. Wait a minute, then use Authorise again.",
    mcp_authorization_provider_unavailable:
      "The service you are signing in to could not be reached, so its sign-in page was not opened. Try again shortly.",
    mcp_authorization_unavailable: "Sign-in cannot be started right now. Try again shortly.",
    mcp_authorization_rejected:
      "The gateway did not accept this authorisation request. That is a fault rather than something you can fix; report it to your administrator.",
    mcp_authorization_unusable:
      "The gateway did not return a usable sign-in link, so nothing was opened. Report this to your administrator.",
    mcp_authorization_expired:
      "The sign-in link had already expired when it was issued, so it was not opened. Use Authorise again.",
    [LAUNCH_UNUSABLE_CODE]: LAUNCH_UNUSABLE_MESSAGE,
    [ENGINE_UNREACHABLE_CODE]: ENGINE_UNREACHABLE_MESSAGE,
  }),
)

export function refusalMessage(code: string): string | undefined {
  return REFUSAL_MESSAGES.get(code)
}

export function engineUnreachable(): McpAuthorisationOutcome {
  return refuse(ENGINE_UNREACHABLE_CODE, ENGINE_UNREACHABLE_MESSAGE)
}

export function unusableLaunch(): McpAuthorisationOutcome {
  return refuse(LAUNCH_UNUSABLE_CODE, LAUNCH_UNUSABLE_MESSAGE)
}

export function readLaunchGrant(value: unknown, requestedName: string, nowMs: number): McpAuthorisationOutcome {
  const record = asRecord(value)
  if (!record) return unusableLaunch()
  const launchUrl = openableLaunchUrl(ownField(record, "launchUrl"))
  if (!launchUrl) return unusableLaunch()
  const expiresAtMs = futureInstant(ownField(record, "expiresAt"), nowMs)
  if (expiresAtMs === undefined) return unusableLaunch()
  const echoed = stringField(record, "serverName")
  return {
    ok: true,
    grant: { serverName: echoed.length > 0 ? echoed : requestedName.trim(), launchUrl, expiresAtMs },
  }
}

export function readRefusal(status: number, body: unknown, codeHint?: string): McpAuthorisationOutcome {
  const refusal = envelopeRefusal(status, body)
  const code = refusalCode(refusal?.code ?? "", codeHint)
  const known = code.length > 0 ? refusalMessage(code) : undefined
  if (known) return refuse(code, known)
  const engineText = shortened(refusal?.message ?? "")
  if (engineText.length > 0) return refuse(code.length > 0 ? code : statusCode(status), engineText)
  return refuse(code.length > 0 ? code : statusCode(status), statusMessage(status))
}

export function launchNotice(grant: McpLaunchGrant, nowMs: number): string {
  return [
    "Opened this server's own sign-in page in your browser.",
    `The link works once and expires ${remainingPhrase(grant.expiresAtMs, nowMs)}.`,
    "If you come back to it later, use Authorise again for a new link.",
  ].join(" ")
}

function refuse(code: string, message: string): McpAuthorisationOutcome {
  return { ok: false, refusal: { code, message } }
}

function refusalCode(fromBody: string, codeHint: string | undefined): string {
  if (CODE_SHAPE.test(fromBody)) return fromBody
  const hint = (codeHint ?? "").trim()
  return CODE_SHAPE.test(hint) ? hint : ""
}

function statusCode(status: number): string {
  return `mcp_authorization_http_${Number.isInteger(status) ? status : 0}`
}

function statusMessage(status: number): string {
  return `Sign-in could not be started, and the engine gave no reason beyond status ${Number.isInteger(status) ? status : 0}. Use Authorise again, and report it if this keeps happening.`
}

function shortened(text: string): string {
  const flattened = text.replace(CONTROL_CHARACTERS, " ").trim()
  if (flattened.length <= MAX_ENGINE_TEXT_LENGTH) return flattened
  return `${flattened.slice(0, MAX_ENGINE_TEXT_LENGTH - 1).trimEnd()}…`
}

function remainingPhrase(expiresAtMs: number, nowMs: number): string {
  const remaining = expiresAtMs - nowMs
  if (remaining < 60_000) return "in under a minute"
  const minutes = Math.round(remaining / 60_000)
  return minutes === 1 ? "in 1 minute" : `in ${minutes} minutes`
}

function openableLaunchUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const candidate = value.trim()
  if (candidate.length === 0) return undefined
  if (new TextEncoder().encode(candidate).length > MAX_LAUNCH_URL_BYTES) return undefined
  if (FORBIDDEN_URL_CHARACTERS.test(candidate)) return undefined
  const parsed = parsedUrl(candidate)
  if (!parsed) return undefined
  if (parsed.username.length > 0 || parsed.password.length > 0) return undefined
  if (parsed.protocol === "https:") return candidate
  return parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname) ? candidate : undefined
}

function parsedUrl(candidate: string): URL | undefined {
  try {
    return new URL(candidate)
  } catch {
    return undefined
  }
}

function futureInstant(value: unknown, nowMs: number): number | undefined {
  const parsed = zTimestamp.safeParse(value)
  if (!parsed.success) return undefined
  const millis = Date.parse(parsed.data)
  return millis > nowMs ? millis : undefined
}
