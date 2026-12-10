import type { z } from "zod"
import type { ConsoleLogger } from "./console-host"

export type ConsoleExtensionAuth = {
  readonly tenantId: string
  readonly userId: string
  readonly email: string
  readonly sessionId?: string
}

export type ConsoleExtensionIdentitySource = "local" | "idp"

export type ConsoleExtensionDirectoryUser = {
  userId: string
  displayName: string
  email: string
  enabled: boolean
  isOwner: boolean
  identitySource: ConsoleExtensionIdentitySource
}

export type ConsoleExtensionDirectoryName = {
  readonly id: string
  readonly displayName: string
  readonly email: string
}

export type ConsoleExtensionUserDirectory = {
  search(tenantId: string, input: { query?: string | null; limit?: number }): Promise<ConsoleExtensionDirectoryUser[]>
  get(tenantId: string, userId: string): Promise<ConsoleExtensionDirectoryUser | null>
  getMany(tenantId: string, userIds: readonly string[]): Promise<ConsoleExtensionDirectoryName[]>
}

export type ConsoleExtensionChatModel = {
  id: string
  providerId: string
  modelId: string
  enabled: boolean
  label: string
}

export type ConsoleExtensionAuditEntry = {
  resource?: string
  resourceId?: string
  action?: string
  details?: Record<string, unknown>
}

export type ConsoleExtensionAuditDiff = {
  readonly before: Record<string, unknown> | null
  readonly after: Record<string, unknown> | null
  readonly changed: readonly string[]
}

export type ConsoleExtensionChange = {
  readonly resource?: string
  readonly resourceId?: string | null
  readonly action?: string
  readonly before?: Record<string, unknown> | null
  readonly after?: Record<string, unknown> | null
  readonly keys?: readonly string[]
  readonly fields?: readonly string[]
  readonly details?: Record<string, unknown>
}

export type ConsoleExtensionMaintenanceAudit = {
  readonly label: string
  readonly tenantId: string
  readonly actorEmail: string
  readonly action: string
  readonly resource: string
  readonly details: Record<string, unknown>
}

export type ConsoleExtensionSubjectMatch = "user_id" | "idp_user_id" | "entra_object_id"

export type ConsoleExtensionSubjectResolution =
  | {
      readonly ok: true
      readonly subjectId: string
      readonly matchedOn: ConsoleExtensionSubjectMatch
      readonly enabled: boolean
    }
  | { readonly ok: false; readonly reason: "unresolved" | "invalid_external_subject" }

export type ConsoleExtensionSubjectLookup = {
  readonly tenantId: string
  readonly externalSubjectId: string
  readonly matchDirectoryId: boolean
  readonly limit: number
}

export type ConsoleExtensionSubjectCandidate = {
  readonly id: string
  readonly idpUserId: string | null
  readonly entraObjectId: string | null
  readonly enabled: boolean
}

export type ConsoleExtensionSignedToken = {
  readonly payload: string
  readonly signature: string
  readonly kid: string
}

export type ConsoleExtensionLicenceEntitlement = {
  readonly status: string
  readonly licensed: boolean
  readonly tier: string
  readonly expiresAt: string | null
  readonly entitlementToken: ConsoleExtensionSignedToken | null
}

export type ConsoleExtensionsHost = {
  readonly logger: ConsoleLogger
  requireAuth(request: Request): Promise<ConsoleExtensionAuth>
  requireRole(request: Request, role: string | readonly string[]): Promise<ConsoleExtensionAuth>
  permissionFlags(auth: ConsoleExtensionAuth): Promise<Readonly<Record<string, boolean>>>
  resolveUserId(auth: ConsoleExtensionAuth): Promise<string>
  hasLicenseFeature(tenantId: string, feature: string): Promise<boolean>
  licenseRequired(message: string, feature: string): never
  reject(status: number, message: string, code: string): never
  httpError(status: number, message: string): never
  isDevelopment(): boolean
  auditLog(
    auth: ConsoleExtensionAuth,
    request: Request,
    status: number,
    entry?: ConsoleExtensionAuditEntry,
  ): Promise<void>
  auditDiff(before: object | null, after: object | null, keys: readonly string[]): ConsoleExtensionAuditDiff
  auditSnapshot(source: object | null, keys: readonly string[]): Record<string, unknown> | null
  recordChange(
    auth: ConsoleExtensionAuth,
    request: Request,
    status: number,
    change: ConsoleExtensionChange,
  ): Promise<void>
  auditMaintenance(entry: ConsoleExtensionMaintenanceAudit): Promise<void>
  readonly users: ConsoleExtensionUserDirectory
  listChatModels(tenantId: string): Promise<ConsoleExtensionChatModel[]>
  findSubjectCandidates(lookup: ConsoleExtensionSubjectLookup): Promise<readonly ConsoleExtensionSubjectCandidate[]>
  parseJsonObject(request: Request): Promise<Record<string, unknown>>
  parseInput<T>(schema: z.ZodType<T>, raw: unknown): T
  createdOnce(
    routeId: string,
    request: Request,
    auth: ConsoleExtensionAuth,
    input: unknown,
    create: () => Promise<Response>,
  ): Promise<Response>
  createdResponse(request: Request, id: string, body: unknown, headers?: Readonly<Record<string, string>>): Response
  presentedBearer(request: Request): string | null
  serviceCredentialRejected(): never
  deploymentTenantId(): Promise<string>
  licenceEntitlement(tenantId: string): Promise<ConsoleExtensionLicenceEntitlement>
  internalJson(data: unknown): Response
  tenantIds(): Promise<readonly string[]>
}

export type ConsoleExtensionRequestEvent = {
  readonly request: Request
  readonly url: URL
  readonly params: Readonly<Record<string, string>>
}

export type ConsoleExtensionPageEvent = ConsoleExtensionRequestEvent & {
  readonly auth: ConsoleExtensionAuth
}

export type ConsoleExtensionActionResult =
  | { readonly kind: "success"; readonly data: Record<string, unknown> }
  | { readonly kind: "failure"; readonly status: number; readonly data: Record<string, unknown> }
  | { readonly kind: "redirect"; readonly status: 303; readonly location: string }

export type ConsoleExtensionPageRoute = {
  readonly feature: string
  readonly label: string
  readonly view: string | null
  readonly params: Readonly<Record<string, string>>
  readonly redirectTo: string | null
  readonly actions: readonly string[]
  load(event: ConsoleExtensionPageEvent): Promise<Record<string, unknown>>
  action(name: string, event: ConsoleExtensionPageEvent): Promise<ConsoleExtensionActionResult>
}

export type ConsoleExtensionMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE"

export type ConsoleExtensionEndpointHandler = (event: ConsoleExtensionRequestEvent) => Promise<Response>

export type ConsoleExtensionEndpoint = {
  readonly params: Readonly<Record<string, string>>
  readonly handlers: Readonly<Partial<Record<ConsoleExtensionMethod, ConsoleExtensionEndpointHandler>>>
}

export type ConsoleExtensionStartupTask = {
  readonly name: string
  run(): Promise<void>
}

export type ConsoleExtensionsModule = {
  page(url: URL): ConsoleExtensionPageRoute | null
  endpoint(pathname: string): ConsoleExtensionEndpoint | null
  resolveSubjectIdentity(input: {
    readonly tenantId: string
    readonly externalSubjectId: string
  }): Promise<ConsoleExtensionSubjectResolution>
  readonly startupTasks: readonly ConsoleExtensionStartupTask[]
}

export type CreateConsoleExtensions = (host: ConsoleExtensionsHost) => ConsoleExtensionsModule

export type ValidateConsoleExtensionsEnv = (env: Readonly<Record<string, string | undefined>>) => Promise<void>

export type ConsoleExtensionActionParam = "op"
