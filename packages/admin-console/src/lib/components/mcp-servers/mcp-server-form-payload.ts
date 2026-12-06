import { parseMcpHeadersText } from "#lib/mcp-headers.ts"
import type { McpSelectableCredentialMode } from "#lib/mcp-credential-modes.ts"
import type { McpServerFormState } from "#lib/mcp-server-preset-types.ts"
import type { McpCredentialIntent } from "./mcp-server-types"
import { MCP_CALL_SETTINGS_INVALID_TIMEOUT, mcpCallSettingsFields, type McpCallSettingsForm } from "./mcp-call-settings-form"

export const MCP_CREDENTIAL_DEFAULT_HEADER = "Authorization"
export const MCP_CREDENTIAL_DEFAULT_SCHEME = "Bearer"

export interface McpCredentialSelection {
  readonly mode: McpSelectableCredentialMode
  readonly intent: McpCredentialIntent
  readonly value: string
  readonly headerName: string
  readonly scheme: string
  readonly storedCredentialPresent: boolean
  readonly oauthClientId: string | null
}

export type McpServerFormBlocker = "shared_key_required" | "invalid_call_settings"

export const MCP_SERVER_FORM_BLOCKER_MESSAGES: Record<McpServerFormBlocker, string> = {
  shared_key_required: "A shared API key server needs a key. Paste one, or choose a different authentication method.",
  invalid_call_settings: MCP_CALL_SETTINGS_INVALID_TIMEOUT,
}

export type McpServerPayloadResult =
  | { readonly ok: true; readonly payload: Record<string, unknown> }
  | { readonly ok: false; readonly reason: McpServerFormBlocker; readonly message: string }

export interface McpServerFormInput {
  readonly form: McpServerFormState
  readonly credential: McpCredentialSelection
  readonly editingId: string | null
  readonly secretsDirty: boolean
  readonly headersDirty: boolean
  readonly callSettings: McpCallSettingsForm
}

export function emptyMcpCredentialSelection(): McpCredentialSelection {
  return {
    mode: "none",
    intent: "keep",
    value: "",
    headerName: MCP_CREDENTIAL_DEFAULT_HEADER,
    scheme: MCP_CREDENTIAL_DEFAULT_SCHEME,
    storedCredentialPresent: false,
    oauthClientId: null,
  }
}

export function isCredentialEditorOpen(selection: McpCredentialSelection): boolean {
  return !selection.storedCredentialPresent || selection.intent === "set"
}

export function isCredentialCleared(selection: McpCredentialSelection): boolean {
  return selection.storedCredentialPresent && selection.intent === "clear"
}

export function describeMcpCredentialBlocker(selection: McpCredentialSelection): McpServerFormBlocker | null {
  if (selection.mode !== "tenant_shared") return null
  if (isCredentialCleared(selection)) return null
  if (selection.storedCredentialPresent) return null
  return selection.value.trim().length > 0 ? null : "shared_key_required"
}

function textToEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const line of text.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const separator = trimmed.indexOf("=")
    if (separator > 0) {
      env[trimmed.slice(0, separator)] = trimmed.slice(separator + 1)
    }
  }
  return env
}

function splitWords(value: string): string[] {
  const trimmed = value.trim()
  return trimmed ? trimmed.split(/\s+/) : []
}

function credentialFields(selection: McpCredentialSelection): Record<string, unknown> {
  if (selection.mode === "per_user_oauth") {
    const oauthClientId = (selection.oauthClientId ?? "").trim()
    return { credentialMode: "per_user_oauth", ...(oauthClientId ? { oauthClientId } : {}) }
  }
  if (selection.mode !== "tenant_shared") {
    return { credentialMode: "none" }
  }
  if (isCredentialCleared(selection)) {
    return { credentialMode: "none" }
  }
  const value = selection.value.trim()
  if (isCredentialEditorOpen(selection) && value.length > 0) {
    return {
      credentialMode: "tenant_shared",
      tenantCredential: {
        headerName: selection.headerName.trim() || MCP_CREDENTIAL_DEFAULT_HEADER,
        scheme: selection.scheme.trim(),
        value,
      },
    }
  }
  return { credentialMode: "tenant_shared" }
}

export function buildMcpServerPayload(input: McpServerFormInput): McpServerPayloadResult {
  const blocker = describeMcpCredentialBlocker(input.credential)
  if (blocker) {
    return { ok: false, reason: blocker, message: MCP_SERVER_FORM_BLOCKER_MESSAGES[blocker] }
  }

  const callSettings = mcpCallSettingsFields(input.callSettings)
  if (!callSettings.ok) {
    return {
      ok: false,
      reason: "invalid_call_settings",
      message: MCP_SERVER_FORM_BLOCKER_MESSAGES.invalid_call_settings,
    }
  }

  const { form, editingId } = input
  const url = form.url.trim()
  const payload: Record<string, unknown> = {
    name: form.name,
    description: form.description || undefined,
    type: form.type,
    command: splitWords(form.command),
    args: splitWords(form.args),
    env: textToEnv(form.envText),
    enabled: form.enabled,
    ...(url ? { url } : {}),
    ...(!editingId || input.secretsDirty ? { secrets: textToEnv(form.secretsText) } : {}),
    ...(!editingId || input.headersDirty ? { headers: parseMcpHeadersText(form.headersText) } : {}),
    ...credentialFields(input.credential),
    ...callSettings.fields,
  }

  return { ok: true, payload }
}
