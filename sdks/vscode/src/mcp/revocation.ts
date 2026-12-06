import type { McpState } from "./inventory"
import { refusalOf } from "../panel/engine-v1"

export interface McpRevocation {
  readonly serverName: string
  readonly nothingStored: boolean
}

export interface McpRevocationRefusal {
  readonly code: string
  readonly message: string
}

export type McpRevocationOutcome =
  | { readonly ok: true; readonly revocation: McpRevocation }
  | { readonly ok: false; readonly refusal: McpRevocationRefusal }

export interface McpRevocationConfirmation {
  readonly message: string
  readonly confirm: string
  readonly cancel: string
}

export const ENGINE_UNREACHABLE_REVOCATION_CODE = "mcp_revocation_engine_unreachable"
export const REVOCATION_UNCONFIRMED_CODE = "mcp_revocation_unusable"
export const REVOCATION_UNRECOGNISED_CODE = "mcp_revocation_unrecognised"
export const NOTHING_STORED_CODE = "mcp_credential_not_found"

export const REVOCATION_ENGINE_CODES = [
  "mcp_policy_stale",
  "mcp_server_unknown",
  "mcp_server_unidentified",
  "mcp_gateway_unreachable",
  "mcp_gateway_unauthenticated",
  "mcp_revocation_denied",
  "mcp_revocation_rate_limited",
  "mcp_revocation_unavailable",
  "mcp_revocation_rejected",
  "mcp_revocation_unusable",
] as const

const CODE_SHAPE = /^[a-z0-9_]{1,64}$/

const REVOCABLE_STATES: readonly McpState[] = ["ready", "unavailable"]

const UNRECOGNISED_REFUSAL_MESSAGE =
  "The revocation was refused in a way this version does not recognise, so nothing was revoked. Update Ellmgate, or report it to your administrator."

const REFUSAL_MESSAGES: ReadonlyMap<string, string> = new Map(
  Object.entries({
    mcp_policy_stale:
      "Ellmgate has no current MCP policy, so nothing was revoked and your stored sign-in is untouched. Refresh the MCP Servers view: its banner says why. Then try again.",
    mcp_server_unknown:
      "No MCP server by that name is offered to you, so nothing was revoked. Refresh the MCP Servers view to see the current list.",
    mcp_server_unidentified:
      "Ellmgate cannot identify this server well enough to revoke your sign-in, so nothing changed. Ask your administrator to check its configuration.",
    mcp_gateway_unreachable:
      "The gateway could not be reached, so nothing was revoked and your stored sign-in is untouched. Check your connection, then try again.",
    mcp_gateway_unauthenticated:
      "Your Ellmgate session is no longer valid, so nothing was revoked. Sign in to Ellmgate again, then try once more.",
    mcp_revocation_denied: "You are not permitted to revoke this stored sign-in. Nothing changed.",
    mcp_revocation_rate_limited:
      "Too many revocation attempts in the last minute, so nothing was revoked. Wait a minute, then try again.",
    mcp_revocation_unavailable:
      "The credential store could not be reached, so nothing was revoked and your stored sign-in is untouched. Try again shortly.",
    mcp_revocation_rejected:
      "The gateway did not accept this revocation request, so nothing was revoked. That is a fault rather than something you can fix; report it to your administrator.",
    [REVOCATION_UNCONFIRMED_CODE]:
      "Ellmgate did not confirm what it revoked, so treat this sign-in as still stored. Try again, and report it if this keeps happening.",
    [REVOCATION_UNRECOGNISED_CODE]: UNRECOGNISED_REFUSAL_MESSAGE,
    [ENGINE_UNREACHABLE_REVOCATION_CODE]:
      "The Ellmgate engine did not answer, so nothing was revoked and your stored sign-in is untouched. Your local file, search and shell tools are unaffected.",
  }),
)

export function revocationRefusalMessage(code: string): string | undefined {
  return REFUSAL_MESSAGES.get(code)
}

export function isRevocable(state: McpState): boolean {
  return REVOCABLE_STATES.includes(state)
}

export function engineUnreachableRevocation(): McpRevocationOutcome {
  return refuse(ENGINE_UNREACHABLE_REVOCATION_CODE)
}

export function readRevocation(status: number, requestedName: string): McpRevocationOutcome {
  const serverName = requestedName.trim()
  if (status !== 204 || serverName.length === 0) return refuse(REVOCATION_UNCONFIRMED_CODE)
  return { ok: true, revocation: { serverName, nothingStored: false } }
}

export function readRevocationRefusal(
  status: number,
  body: unknown,
  requestedName: string,
  codeHint?: string,
): McpRevocationOutcome {
  const code = refusalCode(refusalOf(status, body)?.code ?? "", codeHint)
  if (code === NOTHING_STORED_CODE) {
    return { ok: true, revocation: { serverName: requestedName.trim(), nothingStored: true } }
  }
  return refuse(revocationRefusalMessage(code) ? code : REVOCATION_UNRECOGNISED_CODE)
}

export function revokedNotice(revocation: McpRevocation): string {
  if (revocation.nothingStored) {
    return `${revocation.serverName}: nothing was revoked, because Ellmgate held no stored sign-in for your account. Authorise it when you need its tools.`
  }
  return `${revocation.serverName}: your stored sign-in was deleted, for every client you use. Authorise it again when you need its tools.`
}

export function revocationConfirmation(serverName: string): McpRevocationConfirmation {
  return {
    message: `Revoke your stored sign-in for ${serverName}? Every client you use loses access to it until you sign in again.`,
    confirm: "Revoke sign-in",
    cancel: "Keep it",
  }
}

function refuse(code: string): McpRevocationOutcome {
  return {
    ok: false,
    refusal: { code, message: REFUSAL_MESSAGES.get(code) ?? UNRECOGNISED_REFUSAL_MESSAGE },
  }
}

function refusalCode(fromBody: string, codeHint: string | undefined): string {
  const hint = (codeHint ?? "").trim()
  if (CODE_SHAPE.test(hint)) return hint
  return CODE_SHAPE.test(fromBody) ? fromBody : ""
}
