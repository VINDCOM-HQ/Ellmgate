import z from "zod"
import { ApiError } from "../http/api-error"
import { McpAnnotationTrustSchema } from "./mcp-tool-severity"

export const MCP_CREDENTIAL_MODES = ["none", "tenant_shared", "per_user_oauth", "ema", "identity_forward"] as const

export type McpCredentialMode = (typeof MCP_CREDENTIAL_MODES)[number]

export const MCP_IMPLEMENTED_CREDENTIAL_MODES = [
  "none",
  "tenant_shared",
  "per_user_oauth",
] as const satisfies readonly McpCredentialMode[]

export type McpImplementedCredentialMode = (typeof MCP_IMPLEMENTED_CREDENTIAL_MODES)[number]

export const MCP_CREDENTIAL_MODE_UNAVAILABLE_CODE = "mcp_credential_mode_unavailable"

export const McpCredentialModeSchema = z.enum(MCP_CREDENTIAL_MODES)

export const MCP_TOOL_SEVERITIES = ["read", "unknown", "destructive", "forced"] as const

export const McpToolSeveritySchema = z.enum(MCP_TOOL_SEVERITIES)

export const McpImplementedCredentialModeSchema = z.enum(MCP_IMPLEMENTED_CREDENTIAL_MODES)

export function isImplementedMcpCredentialMode(mode: string): mode is McpImplementedCredentialMode {
  return (MCP_IMPLEMENTED_CREDENTIAL_MODES as readonly string[]).includes(mode)
}

export const MCP_HEADLESS_CAPABLE_CREDENTIAL_MODES = [
  "none",
  "tenant_shared",
] as const satisfies readonly McpCredentialMode[]

export function mcpCredentialModeIsHeadlessCapable(mode: string): boolean {
  return (MCP_HEADLESS_CAPABLE_CREDENTIAL_MODES as readonly string[]).includes(mode)
}

export function unimplementedMcpCredentialModes(): readonly McpCredentialMode[] {
  return MCP_CREDENTIAL_MODES.filter((mode) => !isImplementedMcpCredentialMode(mode))
}

export const MCP_CREDENTIAL_MODE_UNAVAILABLE_MESSAGE = "This credential mode is not available yet"

export function assertImplementedMcpCredentialMode(mode: string): asserts mode is McpImplementedCredentialMode {
  if (isImplementedMcpCredentialMode(mode)) return
  throw new ApiError(422, MCP_CREDENTIAL_MODE_UNAVAILABLE_MESSAGE, MCP_CREDENTIAL_MODE_UNAVAILABLE_CODE, {
    details: { mode, allowedModes: [...MCP_IMPLEMENTED_CREDENTIAL_MODES] },
  })
}

export const MCP_APPROVAL_STATES = ["draft", "approved", "suspended", "archived"] as const

export type McpApprovalState = (typeof MCP_APPROVAL_STATES)[number]

const MCP_SERVER_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/

const httpsUrl = z
  .string()
  .max(2048)
  .refine((value) => {
    try {
      return new URL(value).protocol === "https:"
    } catch {
      return false
    }
  }, "MCP endpoint URL must be a valid HTTPS address")

export const MCP_TENANT_CREDENTIAL_DEFAULT_HEADER = "Authorization"

export const MCP_TENANT_CREDENTIAL_DEFAULT_SCHEME = "Bearer"

export const MCP_TENANT_CREDENTIAL_MAX_LENGTH = 8192

export const MCP_TENANT_CREDENTIAL_MODE = "tenant_shared" as const satisfies McpCredentialMode

const HTTP_TOKEN_PATTERN = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}$/

const HTTP_FIELD_VALUE_PATTERN = /^[\t\x20-\x7e]+$/

const tenantCredentialHeaderName = z
  .string()
  .regex(HTTP_TOKEN_PATTERN, "Credential header name is not a valid HTTP token")

const tenantCredentialScheme = z
  .string()
  .max(32)
  .regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]*$/, "Credential scheme is not a valid HTTP token")

const tenantCredentialValue = z
  .string()
  .min(1)
  .max(MCP_TENANT_CREDENTIAL_MAX_LENGTH)
  .refine((value) => HTTP_FIELD_VALUE_PATTERN.test(value), "Credential value contains unsupported characters")
  .refine((value) => value.trim().length > 0, "Credential value must not be blank")

export const McpTenantCredentialInput = z
  .strictObject({
    headerName: tenantCredentialHeaderName.default(MCP_TENANT_CREDENTIAL_DEFAULT_HEADER),
    scheme: tenantCredentialScheme.default(MCP_TENANT_CREDENTIAL_DEFAULT_SCHEME),
    value: tenantCredentialValue,
  })
  .meta({ ref: "McpTenantCredentialInput" })

export type McpTenantCredentialInput = z.infer<typeof McpTenantCredentialInput>

export const McpTenantCredentialStatus = z
  .object({
    hasTenantCredential: z.boolean(),
    tenantCredentialHeader: z.string(),
    tenantCredentialScheme: z.string(),
    tenantCredentialUpdatedAt: z.string().nullable(),
  })
  .meta({ ref: "McpTenantCredentialStatus" })

export type McpTenantCredentialStatus = z.infer<typeof McpTenantCredentialStatus>

export function buildMcpTenantCredentialHeaderValue(scheme: string, value: string): string {
  const trimmedScheme = scheme.trim()
  const trimmedValue = value.trim()
  if (trimmedScheme.length === 0) return trimmedValue
  const prefix = `${trimmedScheme.toLowerCase()} `
  if (trimmedValue.toLowerCase().startsWith(prefix)) return trimmedValue
  return `${trimmedScheme} ${trimmedValue}`
}

export namespace McpServerControlPlane {
  const Fields = {
    name: z.string().min(1).max(128),
    slug: z.string().min(1).max(64).regex(MCP_SERVER_SLUG_PATTERN, "slug must be lowercase alphanumeric with dashes"),
    description: z.string().max(512),
    url: httpsUrl,
    enabled: z.boolean(),
    credentialMode: McpCredentialModeSchema,
    oauthClientId: z.uuid(),
    resourceIndicator: httpsUrl,
    requestedScopes: z.array(z.string().max(128)).max(32),
    connectTimeoutMs: z.number().int().min(1_000).max(300_000),
    toolCallTimeoutMs: z.number().int().min(1_000).max(300_000),
    annotationTrust: McpAnnotationTrustSchema,
    capturePayloads: z.boolean(),
    env: z.record(z.string(), z.string()),
    secrets: z.record(z.string(), z.string()),
    headers: z.record(z.string(), z.string()),
    tenantCredential: McpTenantCredentialInput.nullable(),
    decommissionedStdioField: z.array(z.string()).max(0, "stdio MCP servers are no longer supported"),
  }

  const credentialMatchesMode = (value: { credentialMode?: string; tenantCredential?: unknown }): boolean =>
    value.tenantCredential === undefined ||
    value.tenantCredential === null ||
    value.credentialMode === undefined ||
    value.credentialMode === MCP_TENANT_CREDENTIAL_MODE

  const TENANT_CREDENTIAL_MODE_REQUIRED = {
    message: `A shared credential can only be stored when credentialMode is ${MCP_TENANT_CREDENTIAL_MODE}`,
    path: ["tenantCredential"],
  }

  export const Create = z
    .strictObject({
      name: Fields.name,
      slug: Fields.slug.optional(),
      description: Fields.description.optional(),
      type: z.enum(["remote"]).default("remote"),
      url: Fields.url,
      enabled: Fields.enabled.default(true),
      command: Fields.decommissionedStdioField.default([]),
      args: Fields.decommissionedStdioField.default([]),
      env: Fields.env.default({}),
      secrets: Fields.secrets.default({}),
      headers: Fields.headers.default({}),
      tenantCredential: Fields.tenantCredential.optional(),
      credentialMode: Fields.credentialMode.default("none"),
      oauthClientId: Fields.oauthClientId.optional(),
      resourceIndicator: Fields.resourceIndicator.optional(),
      requestedScopes: Fields.requestedScopes.default([]),
      connectTimeoutMs: Fields.connectTimeoutMs.optional(),
      toolCallTimeoutMs: Fields.toolCallTimeoutMs.optional(),
      annotationTrust: Fields.annotationTrust.optional(),
      capturePayloads: Fields.capturePayloads.optional(),
    })
    .refine(credentialMatchesMode, TENANT_CREDENTIAL_MODE_REQUIRED)
    .meta({ ref: "McpServerControlPlaneCreate" })

  export type Create = z.infer<typeof Create>

  export const Update = z
    .strictObject({
      name: Fields.name.optional(),
      description: Fields.description.optional(),
      type: z.enum(["remote"]).optional(),
      url: Fields.url.optional(),
      enabled: Fields.enabled.optional(),
      command: Fields.decommissionedStdioField.optional(),
      args: Fields.decommissionedStdioField.optional(),
      env: Fields.env.optional(),
      secrets: Fields.secrets.optional(),
      headers: Fields.headers.optional(),
      tenantCredential: Fields.tenantCredential.optional(),
      credentialMode: Fields.credentialMode.optional(),
      oauthClientId: Fields.oauthClientId.nullable().optional(),
      resourceIndicator: Fields.resourceIndicator.nullable().optional(),
      requestedScopes: Fields.requestedScopes.optional(),
      connectTimeoutMs: Fields.connectTimeoutMs.optional(),
      toolCallTimeoutMs: Fields.toolCallTimeoutMs.optional(),
      annotationTrust: Fields.annotationTrust.optional(),
      capturePayloads: Fields.capturePayloads.optional(),
    })
    .refine(credentialMatchesMode, TENANT_CREDENTIAL_MODE_REQUIRED)
    .meta({ ref: "McpServerControlPlaneUpdate" })

  export type Update = z.infer<typeof Update>
}

export namespace ManagedMcpServer {
  export const Info = z
    .object({
      id: z.string().uuid(),
      tenantId: z.string().uuid(),
      name: z.string().min(1).max(128),
      description: z.string().max(512).optional(),
      type: z.enum(["remote"]).default("remote"),
      command: z.array(z.string()).default([]),
      args: z.array(z.string()).default([]),
      env: z.record(z.string(), z.string()).default({}),
      secrets: z.record(z.string(), z.string()).default({}),
      headers: z.record(z.string(), z.string()).default({}),
      url: z.string().url().optional(),
      enabled: z.boolean().default(true),
      createdAt: z.string().datetime(),
      updatedAt: z.string().datetime(),
    })
    .meta({ ref: "ManagedMcpServer" })

  export type Info = z.infer<typeof Info>

  export const Create = z
    .object({
      name: z.string().min(1).max(128),
      description: z.string().max(512).optional(),
      type: z.enum(["remote"]).default("remote"),
      command: z.array(z.string()).default([]),
      args: z.array(z.string()).default([]),
      env: z.record(z.string(), z.string()).default({}),
      secrets: z.record(z.string(), z.string()).default({}),
      headers: z.record(z.string(), z.string()).default({}),
      url: z.string().url().optional(),
      enabled: z.boolean().default(true),
    })
    .meta({ ref: "ManagedMcpServerCreate" })

  export type Create = z.infer<typeof Create>

  export const Update = Create.partial().meta({ ref: "ManagedMcpServerUpdate" })
  export type Update = z.infer<typeof Update>

  export const Managed = z
    .object({
      id: z.string().uuid(),
      name: z.string(),
      type: z.enum(["remote"]),
      url: z.string().url().optional(),
    })
    .meta({ ref: "ManagedMcpServerManaged" })

  export type Managed = z.infer<typeof Managed>

  export function toManaged(server: Info): Managed {
    return {
      id: server.id,
      name: server.name,
      type: server.type,
      ...(server.url ? { url: server.url } : {}),
    }
  }

  export const SecretsResponse = z
    .object({
      secrets: z.record(z.string(), z.string()).default({}),
      headers: z.record(z.string(), z.string()).default({}),
    })
    .meta({ ref: "ManagedMcpServerSecretsResponse" })

  export type SecretsResponse = z.infer<typeof SecretsResponse>
}
