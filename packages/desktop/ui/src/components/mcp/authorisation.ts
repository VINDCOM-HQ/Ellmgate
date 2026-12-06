import { DateTime } from "luxon"
import { z } from "zod"
import type { LinkOpenBlockedReason } from "@/utils/open-link"
import { mcpIsAuthorisable, mcpStateOf, type McpInventory } from "./inventory"

export const MCP_AUTHORISATION_CODES = [
  "mcp_policy_stale",
  "mcp_server_unknown",
  "mcp_server_not_pending",
  "mcp_gateway_unreachable",
  "mcp_gateway_unauthenticated",
  "mcp_authorization_unconfigured",
  "mcp_authorization_denied",
  "mcp_authorization_rate_limited",
  "mcp_authorization_provider_unavailable",
  "mcp_authorization_unavailable",
  "mcp_authorization_rejected",
  "mcp_authorization_unusable",
  "mcp_authorization_expired",
] as const

export type McpAuthorisationCode = (typeof MCP_AUTHORISATION_CODES)[number]

const REFUSAL_MESSAGE_KEYS = {
  mcp_policy_stale: "mcpPanel.authorise.refusal.policyStale",
  mcp_server_unknown: "mcpPanel.authorise.refusal.serverUnknown",
  mcp_server_not_pending: "mcpPanel.authorise.refusal.notPending",
  mcp_gateway_unreachable: "mcpPanel.authorise.refusal.gatewayUnreachable",
  mcp_gateway_unauthenticated: "mcpPanel.authorise.refusal.gatewayUnauthenticated",
  mcp_authorization_unconfigured: "mcpPanel.authorise.refusal.unconfigured",
  mcp_authorization_denied: "mcpPanel.authorise.refusal.denied",
  mcp_authorization_rate_limited: "mcpPanel.authorise.refusal.rateLimited",
  mcp_authorization_provider_unavailable: "mcpPanel.authorise.refusal.providerUnavailable",
  mcp_authorization_unavailable: "mcpPanel.authorise.refusal.brokerUnavailable",
  mcp_authorization_rejected: "mcpPanel.authorise.refusal.rejected",
  mcp_authorization_unusable: "mcpPanel.authorise.refusal.unusable",
  mcp_authorization_expired: "mcpPanel.authorise.refusal.expired",
} as const satisfies Record<McpAuthorisationCode, string>

export const MCP_AUTHORISATION_UNKNOWN_KEY = "mcpPanel.authorise.refusal.unknown"

export const MCP_AUTHORISATION_UNOPENED_KEY = "mcpPanel.authorise.refusal.unopened"

export const MCP_AUTHORISATION_POPUP_BLOCKED_KEY = "mcpPanel.authorise.refusal.popupBlocked"

const UNOPENED_MESSAGE_KEYS = {
  popup_blocked: MCP_AUTHORISATION_POPUP_BLOCKED_KEY,
  open_failed: MCP_AUTHORISATION_UNOPENED_KEY,
} as const satisfies Record<LinkOpenBlockedReason, string>

const WORKING_KEY = "mcpPanel.authorise.working"

const LAUNCHED_KEY = "mcpPanel.authorise.launched"

const ACTION_KEY = "mcpPanel.authorise.action"

const ACTION_AGAIN_KEY = "mcpPanel.authorise.action.again"

export type McpAuthorisationMessageKey =
  | (typeof REFUSAL_MESSAGE_KEYS)[McpAuthorisationCode]
  | typeof MCP_AUTHORISATION_UNKNOWN_KEY
  | typeof MCP_AUTHORISATION_UNOPENED_KEY
  | typeof MCP_AUTHORISATION_POPUP_BLOCKED_KEY

export type McpLaunchGrant = {
  readonly serverName: string
  readonly launchUrl: string
  readonly expiresAt: string
}

export type McpLaunchParse =
  | { readonly kind: "grant"; readonly grant: McpLaunchGrant }
  | { readonly kind: "refused"; readonly code: McpAuthorisationCode }

export type McpAuthorisationOutcome =
  | { readonly kind: "launched"; readonly serverName: string; readonly expiresAt: string }
  | {
      readonly kind: "refused"
      readonly serverName: string
      readonly code: McpAuthorisationCode | undefined
      readonly messageKey: McpAuthorisationMessageKey
    }

export type McpAuthorisationStatus =
  | { readonly kind: "working"; readonly messageKey: typeof WORKING_KEY }
  | { readonly kind: "launched"; readonly messageKey: typeof LAUNCHED_KEY; readonly expiry: string }
  | { readonly kind: "refused"; readonly messageKey: McpAuthorisationMessageKey }

export type McpAuthorisationView = {
  readonly actionKey: typeof ACTION_KEY | typeof ACTION_AGAIN_KEY
  readonly status?: McpAuthorisationStatus
}

const MAX_LAUNCH_URL_BYTES = 2048

const UNSAFE_LAUNCH_CHARACTER = new RegExp("[\\s\\u0000-\\u001f\\u007f]")

const LOOPBACK_HOST = /^(?:localhost|\[::1\]|127\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i

const LaunchGrantSchema = z.object({
  serverName: z.string(),
  launchUrl: z.string(),
  expiresAt: z.string(),
})

export function readMcpAuthorisationCode(value: unknown): McpAuthorisationCode | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return MCP_AUTHORISATION_CODES.find((code) => code === trimmed)
}

export function mcpAuthorisationMessageKey(code: McpAuthorisationCode | undefined): McpAuthorisationMessageKey {
  return code ? REFUSAL_MESSAGE_KEYS[code] : MCP_AUTHORISATION_UNKNOWN_KEY
}

export function mcpUnopenedMessageKey(reason: LinkOpenBlockedReason): McpAuthorisationMessageKey {
  return UNOPENED_MESSAGE_KEYS[reason]
}

export function openableLaunchUrl(raw: string): string | undefined {
  const candidate = raw.trim()
  if (!candidate || new TextEncoder().encode(candidate).length > MAX_LAUNCH_URL_BYTES) return undefined
  if (UNSAFE_LAUNCH_CHARACTER.test(candidate)) return undefined

  const separator = candidate.indexOf("://")
  if (separator <= 0) return undefined

  const scheme = candidate.slice(0, separator).toLowerCase()
  if (scheme === "https") return candidate
  if (scheme !== "http") return undefined
  return LOOPBACK_HOST.test(authorityHost(candidate.slice(separator + 3))) ? candidate : undefined
}

export function parseMcpLaunchGrant(value: unknown, nowMs: number): McpLaunchParse {
  const parsed = LaunchGrantSchema.safeParse(value)
  if (!parsed.success) return { kind: "refused", code: "mcp_authorization_unusable" }

  const serverName = parsed.data.serverName.trim()
  const launchUrl = openableLaunchUrl(parsed.data.launchUrl)
  const expiresAt = parsed.data.expiresAt.trim()
  const instant = launchInstant(expiresAt)
  if (!serverName || !launchUrl || !instant) return { kind: "refused", code: "mcp_authorization_unusable" }
  if (instant.toMillis() <= nowMs) return { kind: "refused", code: "mcp_authorization_expired" }

  return { kind: "grant", grant: { serverName, launchUrl, expiresAt } }
}

export function mcpLaunchExpiryLabel(expiresAt: string): string | undefined {
  return launchInstant(expiresAt.trim())?.toLocaleString(DateTime.TIME_SIMPLE)
}

export function mcpAuthorisationView(
  outcome: McpAuthorisationOutcome | undefined,
  busy: boolean,
): McpAuthorisationView {
  const status = authorisationStatus(outcome, busy)
  const actionKey = outcome ? ACTION_AGAIN_KEY : ACTION_KEY
  return status ? { actionKey, status } : { actionKey }
}

export function retainedMcpAuthorisations(
  outcomes: Readonly<Record<string, McpAuthorisationOutcome>>,
  inventory: McpInventory,
): Record<string, McpAuthorisationOutcome> {
  return Object.fromEntries(
    Object.entries(outcomes).filter(([serverName]) => {
      const state = mcpStateOf(inventory, serverName)
      return state !== undefined && mcpIsAuthorisable(state)
    }),
  )
}

function authorisationStatus(
  outcome: McpAuthorisationOutcome | undefined,
  busy: boolean,
): McpAuthorisationStatus | undefined {
  if (busy) return { kind: "working", messageKey: WORKING_KEY }
  if (!outcome) return undefined
  if (outcome.kind === "refused") return { kind: "refused", messageKey: outcome.messageKey }
  return {
    kind: "launched",
    messageKey: LAUNCHED_KEY,
    expiry: mcpLaunchExpiryLabel(outcome.expiresAt) ?? outcome.expiresAt,
  }
}

function launchInstant(raw: string): DateTime | undefined {
  const instant = DateTime.fromISO(raw)
  return instant.isValid ? instant : undefined
}

function authorityHost(afterScheme: string): string {
  const authority = afterScheme.split(/[/?#]/, 1)[0] ?? ""
  if (authority.includes("@")) return ""
  if (!authority.startsWith("[")) return authority.split(":")[0] ?? ""
  const closing = authority.indexOf("]")
  return closing === -1 ? "" : authority.slice(0, closing + 1)
}
