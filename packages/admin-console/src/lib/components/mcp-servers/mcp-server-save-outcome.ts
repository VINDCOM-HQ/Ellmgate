import { z } from "zod"

export const McpOauthRegistrationFailure = z.enum(["blocked_target", "refused", "unreachable", "unreadable"])
export type McpOauthRegistrationFailure = z.infer<typeof McpOauthRegistrationFailure>

const McpOauthRegistrationState = z.object({
  status: z.enum(["registered", "deferred", "not_required"]),
  failure: McpOauthRegistrationFailure.nullable(),
})

const DEFERRED_REASONS: ReadonlyMap<McpOauthRegistrationFailure, string> = new Map([
  ["blocked_target", "its registration endpoint is not a permitted public HTTPS address"],
  ["refused", "the authorisation server refused the registration request"],
  ["unreachable", "the registration endpoint could not be reached"],
  ["unreadable", "the authorisation server returned a registration response that could not be read"],
])

export function deferredRegistrationText(failure: McpOauthRegistrationFailure): string {
  const reason = DEFERRED_REASONS.get(failure) ?? "the provider could not complete the registration"
  return `The OAuth application was saved, but it could not be registered with the provider now because ${reason}. The Gateway will register it on the first authorisation instead, and a client registered that way cannot be reclaimed from this console. Save the server again once the provider is reachable to register it properly.`
}

export interface McpServerSaveContext {
  readonly editingId: string | null
}

export interface McpServerSaveToast {
  readonly message: string
  readonly type: "success" | "warning"
}

export interface McpServerSaveOutcome {
  readonly toast: McpServerSaveToast
  readonly deferredRegistrationMessage: string | null
  readonly keepFormOpen: boolean
  readonly editingId: string | null
  readonly linkedOauthClientId: string | null
}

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

function readDeferredRegistrationMessage(data: Record<string, unknown> | null): string | null {
  const state = McpOauthRegistrationState.safeParse(data?.oauthRegistration)
  if (!state.success || state.data.status !== "deferred" || state.data.failure === null) return null
  return deferredRegistrationText(state.data.failure)
}

export function resolveMcpServerSaveOutcome(body: unknown, context: McpServerSaveContext): McpServerSaveOutcome {
  const parsed = readRecord(body)
  const data = readRecord(parsed?.data)
  const savedId = readText(data?.id) ?? context.editingId
  const linkedOauthClientId = readText(data?.oauthClientId)
  const saved = context.editingId ? "MCP server updated." : "MCP server created."
  const deferredRegistrationMessage = readDeferredRegistrationMessage(data)

  if (!deferredRegistrationMessage) {
    return {
      toast: { message: saved, type: "success" },
      deferredRegistrationMessage: null,
      keepFormOpen: false,
      editingId: null,
      linkedOauthClientId,
    }
  }

  if (!savedId) {
    return {
      toast: { message: deferredRegistrationMessage, type: "warning" },
      deferredRegistrationMessage: null,
      keepFormOpen: false,
      editingId: null,
      linkedOauthClientId,
    }
  }

  return {
    toast: { message: saved, type: "warning" },
    deferredRegistrationMessage,
    keepFormOpen: true,
    editingId: savedId,
    linkedOauthClientId,
  }
}
