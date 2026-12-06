import { z } from "zod"

export interface McpServerDiscoverySummary {
  status: "pending" | "synced" | "error" | "awaiting_credential"
  syncError: string | null
  lastSyncedAt: string | null
  lastAttemptedAt: string | null
  nextAttemptAt: string | null
  consecutiveFailureCount: number
}

export interface McpServer {
  id: string
  name: string
  description: string | null
  type: string
  command: string[]
  args: string[]
  env: Record<string, string>
  secrets: Record<string, string>
  headers: Record<string, string>
  url: string | null
  enabled: boolean
  approvalState: string
  credentialMode: string
  oauthClientId: string | null
  hasTenantCredential: boolean
  tenantCredentialHeader: string
  tenantCredentialScheme: string
  tenantCredentialUpdatedAt: string | null
  toolCount?: number
  discovery?: McpServerDiscoverySummary | null
  connectTimeoutMs?: number
  toolCallTimeoutMs?: number
  annotationTrust?: string
  capturePayloads?: boolean
}

export const McpOauthClientSummary = z.object({
  id: z.string(),
  label: z.string(),
  issuer: z.string(),
  registrationMode: z.string(),
  enabled: z.boolean(),
  usable: z.boolean(),
  registered: z.boolean().optional(),
})
export type McpOauthClientSummary = z.infer<typeof McpOauthClientSummary>

export const McpOauthRegistrationApproach = z.enum([
  "pre_registered",
  "cimd",
  "dcr",
  "manual_required",
  "pkce_unsupported",
])
export type McpOauthRegistrationApproach = z.infer<typeof McpOauthRegistrationApproach>

export const McpOauthRegistrationPreview = z.object({
  issuer: z.string().nullable(),
  approach: McpOauthRegistrationApproach,
  registrationMode: z.string().nullable(),
  manualReason: z.enum(["discovery_failed", "no_registration_path"]).nullable(),
  providerDocumentationUrl: z.string().optional(),
})
export type McpOauthRegistrationPreview = z.infer<typeof McpOauthRegistrationPreview>

export const McpConnectionTestResult = z.object({
  success: z.boolean(),
  status: z.string(),
  reachable: z.boolean().optional(),
  message: z.string(),
  httpStatus: z.number().int().optional(),
  recommendedCredentialMode: z.string().optional(),
  oauthRegistration: McpOauthRegistrationPreview.optional(),
})
export type McpConnectionTestResult = z.infer<typeof McpConnectionTestResult>

export type McpCredentialIntent = "keep" | "set" | "clear"
