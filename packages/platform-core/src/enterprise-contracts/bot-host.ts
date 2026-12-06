import type { z } from "zod"
import type { InvalidRequestIssue } from "../http/api-error"
import type { Page } from "../http/page"
import type { UserKeyDocuments } from "../enrollment/user-key-documents"
import type { License } from "../schemas/license"
import type { MemoryPolicy } from "../schemas/memory-policy"
import type { ConfigSignature } from "../security/config-signature"
import type { RateLimiter } from "../security/rate-limiter"
import type { CreatedOnce } from "../http/created-once"

export type BotHostAssuranceTier = "idp_verified" | "platform_strong" | "idp_linked" | "attested_email"

export type BotHostDelegationContext = {
  readonly botHostId: string
  readonly replicaId: string
  readonly epoch: number
  readonly tier: BotHostAssuranceTier
  readonly jti: string
  readonly consoleUserId: string
  readonly tools: readonly string[]
  readonly mcpServers: readonly string[]
}

export type BotHostDelegatedPrincipal = {
  readonly tenantId: string
  readonly userId: string
  readonly email: string
  readonly roles: string[]
  readonly clientId: string
  readonly bearerAuthTime: number
  readonly bearerIssuedAt: number
  readonly delegation: BotHostDelegationContext
}

export type BotHostSession = {
  readonly id: string
  readonly idpType: string
}

export type BotHostAuthContext = {
  readonly tenantId: string
  readonly userId: string
  readonly email: string
  readonly roles: readonly string[]
  readonly session: BotHostSession | null
  readonly delegation?: BotHostDelegationContext
}

export type BotHostRevocation =
  | { readonly kind: "bot_host"; readonly botHostId: string }
  | {
      readonly kind: "bot_replica"
      readonly botHostId: string
      readonly replicaId: string
      readonly keyThumbprint: string
    }
  | { readonly kind: "bot_epoch"; readonly botHostId: string; readonly epoch: number }
  | { readonly kind: "user_offboarded"; readonly userId: string }

export type BotHostAdminActor = {
  readonly userUuid: string | null
  readonly auditId: string
  readonly email: string | null
}

export type BotHostSigningMaterial = {
  readonly kid: string
  readonly publicKey: string
  readonly privateKey: CryptoKey
  readonly next?: ConfigSignature.Link
  readonly chain: readonly ConfigSignature.Link[]
  readonly recovery?: ConfigSignature.RecoveryKey
}

export type BotHostCertifiedKey = {
  readonly userKeyId: string
  readonly userKeyPub: string
  readonly userKeyThumbprint: string
  readonly enrollmentId: string
  readonly deviceKeyThumbprint: string
  readonly binding: UserKeyDocuments.CertBinding
  readonly attestedAt: Date | null
}

export type BotHostDeviceCertRequest = {
  readonly subject: string
  readonly now: Date
  readonly attestationMaxAgeHours: number
  readonly cert: BotHostCertifiedKey
}

export type BotHostIssuerJwk = {
  readonly kid: string
  readonly kty?: string
  readonly use?: string
  readonly alg: string
  readonly n?: string
  readonly e?: string
}

export type BotHostDirectoryUser = {
  readonly authSource: string
  readonly isGuest: boolean
  readonly email: string
  readonly idpUserId: string
}

export type BotHostCatalogModel = {
  readonly modelType?: string | null
  readonly modelId: string
}

export type BotHostSkillRow = {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly content: string
  readonly disabled: boolean
  readonly createdAt: Date | string
}

export type BotHostDeliveredSkill = {
  readonly name: string
  readonly description: string
  readonly content: string
}

export type BotHostRedisClient = {
  set(key: string, value: string, mode: "EX", seconds: number): Promise<unknown>
  getdel(key: string): Promise<string | null>
  get(key: string): Promise<string | null>
}

export type BotHostLimitKeys<B extends string> = Readonly<Partial<Record<Exclude<B, "global">, string>>> & {
  readonly global?: boolean
}

export type BotHostLimitTable<A extends string, B extends string> = Readonly<
  Record<A, Readonly<Partial<Record<B, RateLimiter.RateLimitConfig>>>>
>

export type BotHostLogger = {
  readonly info: (message: string, context?: Record<string, unknown>) => void
  readonly warn: (message: string, context?: Record<string, unknown>) => void
  readonly error: (message: string, context?: Record<string, unknown>) => void
  readonly debug: (message: string, context?: Record<string, unknown>) => void
}

export type BotHostConsoleEnv = {
  readonly ADMIN_CONSOLE_URL: string
  readonly ENCRYPTION_KEY: string
}

export type BotHostLicensedFeature = License.FeatureFlagKey

export type BotHostIngestInput = {
  readonly request: Request
  readonly scope: string
  readonly bytes: Uint8Array
  readonly ingest: () => Promise<number>
}

export type BotHostIngestOutcome =
  | { readonly kind: "stored"; readonly accepted: number; readonly replayed: boolean }
  | { readonly kind: "refused"; readonly response: Response }

export interface BotHostConsoleHost<TSchema, TWriter> {
  readonly schema: TSchema
  readonly systemAuditActorId: string
  readonly noStore: Readonly<Record<string, string>>
  readonly logger: BotHostLogger
  env(): BotHostConsoleEnv
  requireAuth(request: Request, options?: { readonly allowDelegated?: boolean }): Promise<BotHostAuthContext>
  requireRole(request: Request, permission: string | readonly string[]): Promise<BotHostAuthContext>
  validateCsrf(request: Request, session: BotHostSession): void
  parseBody<T>(request: Request, schema: z.ZodType<T>): Promise<T>
  parseInput<T>(schema: z.ZodType<T>, raw: unknown): T
  paginate: Page.Paginate
  createdOnce: CreatedOnce.Run
  requireEnterpriseFeature(tenantId: string, feature: "botHosts"): Promise<void>
  licensed(tenantId: string, feature: BotHostLicensedFeature): Promise<boolean>
  resolveAdminActor(auth: BotHostAuthContext): Promise<BotHostAdminActor>
  canonicalConsoleUrl(): string | null
  allowEnrollmentRequest(
    action: "revoke",
    keys: { readonly address?: string; readonly subject?: string; readonly global?: boolean },
  ): Promise<boolean>
  trustedClientAddress(request: Request): string
  readBoundedBytes(request: Request, maxBytes: number): Promise<Uint8Array | null>
  ingestOnce(input: BotHostIngestInput): Promise<BotHostIngestOutcome>
  rateLimitedResponse(): Response
  invalidRequestResponse(issues: readonly InvalidRequestIssue[]): Response
  codedErrorResponse(
    status: number,
    code: string,
    message: string,
    headers?: Readonly<Record<string, string>>,
  ): Response
  loadSigningMaterial(tenantId: string): Promise<BotHostSigningMaterial>
  issueDeviceCert(tenantId: string, request: BotHostDeviceCertRequest): Promise<{ readonly header: string }>
  sealEnrollmentKey(tenantId: string, tokenId: string, key: Uint8Array): Promise<string>
  reserveNonce(scope: "bot", value: string, ttlSeconds: number): Promise<boolean>
  withinProofWindow(ts: number, now: Date): boolean
  uniqueViolation(error: unknown): { readonly constraint: string | null } | null
  credentialIssuedBeforeEpoch(validAfter: Date | null | undefined, issuedAtSeconds: number): boolean
  ssoDirectoryId(): string | null
  verifyIdpTokenForAudiences(token: string, audiences: readonly string[]): Promise<Record<string, unknown>>
  redis(): Promise<BotHostRedisClient | null>
  createLimiterSet<A extends string, B extends string>(input: {
    readonly prefix: string
    readonly table: BotHostLimitTable<A, B>
    readonly buckets: readonly B[]
  }): (action: A, keys: BotHostLimitKeys<B>) => Promise<boolean>
  perMinute(count: number): RateLimiter.RateLimitConfig
  perHour(count: number): RateLimiter.RateLimitConfig
  publicJwks(): Promise<{ readonly keys: readonly BotHostIssuerJwk[] }>
  signLocalJwt(payload: Readonly<Record<string, unknown>>, typ: string): Promise<string>
  verifyLocalSignature(token: string, expectedTyp?: string): Promise<Record<string, unknown>>
  loadAgentMemoryPolicy(tenantId: string): Promise<MemoryPolicy.Managed>
  resolveDefaultPersonaName(tenantId: string, app: "bots"): Promise<string | null>
  resolveMatchedRoleIdsForSubject(input: {
    readonly tenantId: string
    readonly subjectId: string
    readonly groups: readonly string[]
  }): Promise<string[]>
  deliverableSkills(rows: readonly BotHostSkillRow[], tenantId: string): BotHostDeliveredSkill[]
  isAgentCatalogModel(model: BotHostCatalogModel): boolean
  isDirectoryMember(user: BotHostDirectoryUser): boolean
  recordBotRevocation(tenantId: string, revocation: BotHostRevocation, writer?: TWriter): Promise<void>
}

export type BotHostReplicaAttachInput = {
  readonly tenantId: string
  readonly botHostId: string
  readonly activationId: string
  readonly keyPub: string
  readonly keyThumbprint: string
  readonly hostname: string | null
  readonly clientAddress: string
  readonly now: Date
}

export type BotHostReplicaRefusal = "revoked" | "exhausted"

export type BotHostAdminHandlers = {
  readonly listHosts: (request: Request) => Promise<Response>
  readonly createHost: (request: Request) => Promise<Response>
  readonly getHost: (request: Request, id: string | undefined) => Promise<Response>
  readonly updateHost: (request: Request, id: string | undefined) => Promise<Response>
  readonly hostAction: (
    request: Request,
    id: string | undefined,
    action: "suspend" | "resume" | "revoke",
  ) => Promise<Response>
  readonly revokeReplica: (request: Request, id: string | undefined, replicaId: string | undefined) => Promise<Response>
  readonly registrationToken: (request: Request, id: string | undefined) => Promise<Response>
  readonly settings: (request: Request) => Promise<Response>
  readonly discordLinks: (request: Request) => Promise<Response>
  readonly revokeDiscordLink: (request: Request, linkId: string | undefined) => Promise<Response>
}

export type BotHostUserHandlers = {
  readonly discordStatus: (request: Request) => Promise<Response>
  readonly discordConnect: (request: Request) => Promise<Response>
  readonly discordAuthorization: (request: Request, flowId: string) => Promise<Response>
  readonly discordCallback: (request: Request, flowId: string) => Promise<Response>
  readonly discordDisconnect: (request: Request) => Promise<Response>
}

export type BotHostAgentHandlers = {
  readonly leaseAcquire: (request: Request) => Promise<Response>
  readonly leaseRenewal: (request: Request) => Promise<Response>
  readonly leaseRelease: (request: Request) => Promise<Response>
  readonly delegate: (request: Request) => Promise<Response>
  readonly rotateKey: (request: Request) => Promise<Response>
  readonly identityChange: (request: Request) => Promise<Response>
  readonly revocations: (request: Request) => Promise<Response>
  readonly audit: (request: Request) => Promise<Response>
  readonly turnConfig: (request: Request) => Promise<Response>
}

export type BotHostConsoleModule<TTx> = {
  readonly admin: BotHostAdminHandlers
  readonly user: BotHostUserHandlers
  readonly agent: BotHostAgentHandlers
  readonly authenticateDelegated: (request: Request, token: string) => Promise<BotHostDelegatedPrincipal>
  readonly attachReplica: (tx: TTx, input: BotHostReplicaAttachInput) => Promise<string>
  readonly replicaRefusal: (error: unknown) => BotHostReplicaRefusal | null
  readonly revokeReplicaForActivation: (
    tx: TTx,
    input: { readonly tenantId: string; readonly activationId: string; readonly now: Date },
  ) => Promise<number>
}

export type BotHostConsoleFactory<TSchema, TWriter, TTx> = (
  host: BotHostConsoleHost<TSchema, TWriter>,
) => BotHostConsoleModule<TTx>
