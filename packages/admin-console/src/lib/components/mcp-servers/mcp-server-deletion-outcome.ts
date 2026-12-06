import { errorCodeOf } from "@vindcom/platform-core/http/error-body"
export interface McpServerDeletionResponse {
  readonly ok: boolean
  readonly status: number
  readonly body: unknown
}

export type McpServerDeletionTone = "success" | "warning" | "error"

export interface McpServerDeletionReport {
  readonly deleted: boolean
  readonly message: string
  readonly tone: McpServerDeletionTone
  readonly needsAttention: boolean
}

const FAILURE_COPY: Record<string, string> = {
  mcp_credential_purge_unavailable:
    "was NOT deleted: the gateway could not be asked to purge the OAuth credentials its users have stored for it. Nothing has changed. Try again once the gateway is reachable.",
  mcp_credential_purge_unusable:
    "was NOT deleted: the gateway's answer about purging its stored user credentials could not be read, so it is unclear what happened. Nothing has changed here.",
}

const UNKNOWN_FAILURE = "was not deleted. Nothing has changed. Try again."

function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function readWhole(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0
}

function readText(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null
}

function credentialSentence(credentialsPurged: number, principalsAffected: number): string {
  if (credentialsPurged === 0) return "No user had stored a credential for it."
  const people = principalsAffected === 1 ? "1 person" : `${principalsAffected} people`
  const credentials = credentialsPurged === 1 ? "1 stored credential" : `${credentialsPurged} stored credentials`
  return `${credentials} belonging to ${people} were purged from the gateway vault.`
}

export function describeMcpServerDeletion(
  serverName: string,
  response: McpServerDeletionResponse,
): McpServerDeletionReport {
  if (!response.ok) {
    const code = errorCodeOf(response.body)
    const copy = (code && FAILURE_COPY[code]) || UNKNOWN_FAILURE
    return { deleted: false, message: `${serverName} ${copy}`, tone: "error", needsAttention: true }
  }

  const data = readRecord(readRecord(response.body)?.data) ?? {}
  const purge = readText(data.credentialPurge)

  if (purge === "skipped") {
    return {
      deleted: true,
      message: `${serverName} was deleted. No gateway is configured, so there were no stored user credentials to purge.`,
      tone: "warning",
      needsAttention: true,
    }
  }

  const credentialsPurged = readWhole(data.credentialsPurged)
  const principalsAffected = readWhole(data.principalsAffected)
  const upstream = readText(data.upstreamRevocation)
  const tokensFailed = readWhole(data.upstreamTokensFailed)
  const purged = credentialSentence(credentialsPurged, principalsAffected)

  if (credentialsPurged > 0 && upstream === "failed") {
    const tokens = tokensFailed === 1 ? "1 token" : `${tokensFailed} tokens`
    return {
      deleted: true,
      message: `${serverName} was deleted and ${purged.charAt(0).toLowerCase()}${purged.slice(1)} The provider would not accept ${tokens}, so revoke them in the provider's own console.`,
      tone: "warning",
      needsAttention: true,
    }
  }

  if (credentialsPurged > 0 && upstream === "not_attempted") {
    return {
      deleted: true,
      message: `${serverName} was deleted and ${purged.charAt(0).toLowerCase()}${purged.slice(1)} They could not be revoked with the provider, so revoke them in the provider's own console.`,
      tone: "warning",
      needsAttention: true,
    }
  }

  return {
    deleted: true,
    message: `${serverName} was deleted. ${purged}`,
    tone: "success",
    needsAttention: false,
  }
}
