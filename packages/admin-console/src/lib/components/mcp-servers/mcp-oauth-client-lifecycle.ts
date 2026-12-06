import { parseErrorResponse } from "@vindcom/platform-core/http/error-body"
import type { McpOauthClientSummary } from "./mcp-server-types"

export type McpOauthClientRegistrationState = "registered" | "deferred"

export interface McpOauthClientRegistrationStatus {
  readonly state: McpOauthClientRegistrationState
  readonly label: string
  readonly badgeClass: string
  readonly detail: string
}

export interface McpOauthClientRemovalConfirmation {
  readonly title: string
  readonly message: string
  readonly confirmLabel: string
  readonly variant: "danger"
}

export type McpOauthUpstreamDeregistration = "succeeded" | "failed" | "not_attempted"

export type McpOauthUpstreamFailure = "blocked_target" | "refused" | "unreachable" | "unreadable"

export type McpOauthClientRemovalResult =
  | {
      readonly status: "removed"
      readonly upstreamDeregistration: McpOauthUpstreamDeregistration
      readonly upstreamFailure: McpOauthUpstreamFailure | null
    }
  | { readonly status: "in_use"; readonly message: string | null }
  | { readonly status: "failed"; readonly message: string | null }

export interface McpOauthClientRemovalOutcome {
  readonly tone: "success" | "warning" | "error"
  readonly message: string
  readonly removed: boolean
}

export interface McpOauthClientServerLink {
  readonly name: string
  readonly oauthClientId: string | null
}

const UPSTREAM_DEREGISTRATIONS: readonly McpOauthUpstreamDeregistration[] = ["succeeded", "failed", "not_attempted"]

const UPSTREAM_FAILURES: readonly McpOauthUpstreamFailure[] = ["blocked_target", "refused", "unreachable", "unreadable"]

const UPSTREAM_FAILURE_REASONS: Record<McpOauthUpstreamFailure, string> = {
  blocked_target: "its management address is not a permitted public HTTPS address",
  refused: "the provider refused the request",
  unreachable: "the provider could not be reached",
  unreadable: "the provider's answer could not be read",
}

const REGISTERED_LABELS: Record<string, string> = {
  dcr: "Registered",
  cimd: "Metadata document",
  pre_registered: "Created at the provider",
}

const REGISTERED_DETAILS: Record<string, string> = {
  dcr: "The provider issued this application's client ID. Removing it here also asks the provider to delete it.",
  cimd: "The provider identifies this application by its hosted metadata document, so there is nothing to reclaim at the provider.",
  pre_registered:
    "This uses the client ID you entered. Removing it here leaves the provider's own application in place.",
}

const DEFERRED_DETAIL =
  "Nobody is blocked. The gateway will register an application the first time someone signs in. To have the console register it instead, save this server again once the provider is reachable."

function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function readText(value: unknown): string | null {
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function normaliseRegistrationMode(mode: string): string {
  return mode === "dcr" || mode === "cimd" ? mode : "pre_registered"
}

export function describeMcpOauthClientRegistration(
  client: McpOauthClientSummary,
): McpOauthClientRegistrationStatus | null {
  if (client.registered === undefined) return null

  if (!client.registered) {
    return {
      state: "deferred",
      label: "Not yet registered",
      badgeClass: "badge badge-blue",
      detail: DEFERRED_DETAIL,
    }
  }

  const mode = normaliseRegistrationMode(client.registrationMode)
  return {
    state: "registered",
    label: REGISTERED_LABELS[mode] ?? REGISTERED_LABELS.pre_registered,
    badgeClass: "badge badge-green",
    detail: REGISTERED_DETAILS[mode] ?? REGISTERED_DETAILS.pre_registered,
  }
}

function removalMessage(client: McpOauthClientSummary): string {
  const named = `Remove "${client.label}"?`
  const mode = normaliseRegistrationMode(client.registrationMode)

  if (mode === "cimd") {
    return `${named} Only the record held here is removed. The metadata document the authorisation server reads stays where it is, and anyone who has already authorised has to authorise again.`
  }

  if (mode === "pre_registered") {
    return `${named} Only the record held here is removed. The application you registered at ${client.issuer} stays in place, so delete it there as well if you no longer want it. Anyone who has already authorised has to authorise again.`
  }

  if (!client.registered) {
    return `${named} Nothing was registered at ${client.issuer} for it yet, so only the record held here is removed. Anyone who has already authorised has to authorise again.`
  }

  return `${named} Ellmgate also asks ${client.issuer} to delete the client registration it issued, so anyone who has already authorised has to authorise again. This cannot be undone.`
}

export function buildMcpOauthClientRemovalConfirmation(
  client: McpOauthClientSummary,
): McpOauthClientRemovalConfirmation {
  return {
    title: "Remove OAuth application",
    message: removalMessage(client),
    confirmLabel: "Remove application",
    variant: "danger",
  }
}

export function readMcpOauthClientRemovalResult(status: number, body: unknown): McpOauthClientRemovalResult {
  const parsed = readRecord(body)

  if (status >= 200 && status < 300) {
    const data = readRecord(parsed?.data)
    const reported = readText(data?.upstreamDeregistration)
    const upstreamDeregistration = UPSTREAM_DEREGISTRATIONS.find((value) => value === reported) ?? "not_attempted"
    const failure = readText(data?.upstreamDeregistrationFailure)
    return {
      status: "removed",
      upstreamDeregistration,
      upstreamFailure: UPSTREAM_FAILURES.find((value) => value === failure) ?? null,
    }
  }

  const message = parseErrorResponse(parsed)?.error.message ?? null
  if (status === 409) return { status: "in_use", message }
  return { status: "failed", message }
}

export function formatMcpServerNameList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? ""
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
}

function inUseMessage(result: { readonly message: string | null }, linkedServerNames: readonly string[]): string {
  if (linkedServerNames.length > 0) {
    const plural = linkedServerNames.length > 1
    return `${formatMcpServerNameList(linkedServerNames)} still ${plural ? "authorise" : "authorises"} through this application. Change ${plural ? "their" : "its"} authentication, or link ${plural ? "them" : "it"} to another application, before removing it.`
  }
  if (result.message) return result.message
  return "An MCP server still authorises through this application. Change its authentication, or link it to another application, before removing it."
}

function removedMessage(
  upstreamDeregistration: McpOauthUpstreamDeregistration,
  upstreamFailure: McpOauthUpstreamFailure | null,
): McpOauthClientRemovalOutcome {
  if (upstreamDeregistration === "succeeded") {
    return {
      tone: "success",
      message: "OAuth application removed, and the provider deleted the client registration it had issued.",
      removed: true,
    }
  }

  if (upstreamDeregistration === "not_attempted") {
    return {
      tone: "success",
      message: "OAuth application removed. There was no client registration at the provider to reclaim.",
      removed: true,
    }
  }

  const because = upstreamFailure ? ` because ${UPSTREAM_FAILURE_REASONS[upstreamFailure]}` : ""
  return {
    tone: "warning",
    message: `OAuth application removed here, but the provider still holds the client registration it issued${because}. Delete it in the provider's own console so nothing is left orphaned there.`,
    removed: true,
  }
}

export function describeMcpOauthClientRemovalOutcome(
  result: McpOauthClientRemovalResult,
  linkedServerNames: readonly string[],
): McpOauthClientRemovalOutcome {
  if (result.status === "removed") {
    return removedMessage(result.upstreamDeregistration, result.upstreamFailure)
  }

  if (result.status === "in_use") {
    return { tone: "error", message: inUseMessage(result, linkedServerNames), removed: false }
  }

  return { tone: "error", message: result.message ?? "The OAuth application could not be removed.", removed: false }
}

export function namesOfServersUsingMcpOauthClient(
  links: readonly McpOauthClientServerLink[],
  oauthClientId: string | null,
): string[] {
  if (!oauthClientId) return []
  return links.filter((link) => link.oauthClientId === oauthClientId).map((link) => link.name)
}
