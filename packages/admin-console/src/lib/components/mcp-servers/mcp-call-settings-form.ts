import { z } from "zod"
import {
  MCP_ANNOTATION_TRUST_DEFAULT,
  McpAnnotationTrustSchema,
  type McpAnnotationTrust,
} from "@vindcom/platform-core/schemas/mcp-tool-severity"

export const MCP_TIMEOUT_MIN_SECONDS = 1
export const MCP_TIMEOUT_MAX_SECONDS = 300
export const MCP_TIMEOUT_DEFAULT_SECONDS = 30

const MS_PER_SECOND = 1_000

export const MCP_CALL_SETTINGS_INVALID_TIMEOUT = `Timeouts must be whole seconds from ${MCP_TIMEOUT_MIN_SECONDS} to ${MCP_TIMEOUT_MAX_SECONDS}.`

export const MCP_CALL_SETTINGS_HELP = {
  connectTimeout: `How long the gateway waits to connect to this server and list its tools, in seconds (1 to 300).`,
  toolCallTimeout: `How long one tool call to this server may run before the gateway stops waiting, in seconds (1 to 300).`,
  annotationTrust:
    "Untrusted: the server's read only and destructive hints never lower a tool's risk, so every tool counts as destructive unless you set a level. Trusted: the hints set each tool's risk unless you set a level. Trust only a server you control.",
  capturePayloads:
    "Record every tool call to this server with who made it, the tool, the outcome and how long it took. Arguments and results are kept only after the data protection scanner (Enterprise) has redacted them.",
} as const

export type McpCallSettingsForm = {
  readonly connectTimeoutSeconds: string
  readonly toolCallTimeoutSeconds: string
  readonly annotationTrust: McpAnnotationTrust
  readonly capturePayloads: boolean
}

export type McpCallSettingsFields = {
  readonly connectTimeoutMs: number
  readonly toolCallTimeoutMs: number
  readonly annotationTrust: McpAnnotationTrust
  readonly capturePayloads: boolean
}

export type McpCallSettingsResult =
  | { readonly ok: true; readonly fields: McpCallSettingsFields }
  | { readonly ok: false; readonly message: string }

export type StoredMcpCallSettings = {
  readonly connectTimeoutMs?: number
  readonly toolCallTimeoutMs?: number
  readonly annotationTrust?: string
  readonly capturePayloads?: boolean
}

const TimeoutSeconds = z
  .string()
  .trim()
  .regex(/^\d{1,3}$/)
  .transform(Number)
  .pipe(z.number().int().min(MCP_TIMEOUT_MIN_SECONDS).max(MCP_TIMEOUT_MAX_SECONDS))

export function defaultMcpCallSettingsForm(): McpCallSettingsForm {
  return {
    connectTimeoutSeconds: String(MCP_TIMEOUT_DEFAULT_SECONDS),
    toolCallTimeoutSeconds: String(MCP_TIMEOUT_DEFAULT_SECONDS),
    annotationTrust: MCP_ANNOTATION_TRUST_DEFAULT,
    capturePayloads: false,
  }
}

function secondsOf(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return String(MCP_TIMEOUT_DEFAULT_SECONDS)
  return String(Math.round(ms / MS_PER_SECOND))
}

export function mcpCallSettingsFormOf(server: StoredMcpCallSettings): McpCallSettingsForm {
  const trust = McpAnnotationTrustSchema.safeParse(server.annotationTrust)
  return {
    connectTimeoutSeconds: secondsOf(server.connectTimeoutMs),
    toolCallTimeoutSeconds: secondsOf(server.toolCallTimeoutMs),
    annotationTrust: trust.success ? trust.data : MCP_ANNOTATION_TRUST_DEFAULT,
    capturePayloads: server.capturePayloads === true,
  }
}

export function mcpCallSettingsFields(form: McpCallSettingsForm): McpCallSettingsResult {
  const connect = TimeoutSeconds.safeParse(form.connectTimeoutSeconds)
  const toolCall = TimeoutSeconds.safeParse(form.toolCallTimeoutSeconds)
  if (!connect.success || !toolCall.success) return { ok: false, message: MCP_CALL_SETTINGS_INVALID_TIMEOUT }
  return {
    ok: true,
    fields: {
      connectTimeoutMs: connect.data * MS_PER_SECOND,
      toolCallTimeoutMs: toolCall.data * MS_PER_SECOND,
      annotationTrust: form.annotationTrust,
      capturePayloads: form.capturePayloads,
    },
  }
}
