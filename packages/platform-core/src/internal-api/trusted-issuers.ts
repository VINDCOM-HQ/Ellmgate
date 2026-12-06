import z from "zod"
import { LoggingSettings } from "../schemas/logging-settings"

export namespace TrustedIssuersDocument {
  const MAX_ISSUERS = 16
  const MAX_KEYS = 32
  const MAX_AUDIENCES = 64
  const MAX_EXEMPT_CLIENTS = 16
  const MIN_ATTESTATION_HOURS = 1
  const MAX_ATTESTATION_HOURS = 168

  export const MAX_ABSOLUTE_TIMEOUT_HOURS = 720
  export const PROVIDERS = ["entra", "okta", "auth0", "keycloak", "oidc"] as const
  export const GATEWAY_POLICY_MODES = ["report", "enforce"] as const

  export const ClaimName = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/)

  export const ClientId = z.string().regex(/^[\x21-\x7e]{1,256}$/)

  export const ExemptClient = z.strictObject({
    issuer: z.enum(["local", "enterprise"]),
    clientId: ClientId,
  })
  export type ExemptClient = z.infer<typeof ExemptClient>

  export const DevicePolicy = z.strictObject({
    mode: z.enum(GATEWAY_POLICY_MODES),
    attestationMaxAgeHours: z.number().int().min(MIN_ATTESTATION_HOURS).max(MAX_ATTESTATION_HOURS),
    exemptClients: z
      .array(ExemptClient)
      .max(MAX_EXEMPT_CLIENTS)
      .refine(
        (clients) => new Set(clients.map((client) => `${client.issuer}\n${client.clientId}`)).size === clients.length,
        "exempt clients must be unique",
      ),
  })
  export type DevicePolicy = z.infer<typeof DevicePolicy>

  export const PublicSigningKeyShape = {
    kty: z.literal("RSA"),
    n: z.string().min(1).max(2048),
    e: z.string().min(1).max(16),
    alg: z.literal("RS256"),
    use: z.literal("sig"),
    kid: z.string().min(1).max(256),
  }
  export const PublicSigningKey = z.strictObject(PublicSigningKeyShape)
  export type PublicSigningKey = z.infer<typeof PublicSigningKey>

  const Audiences = z.array(z.string().min(1).max(256)).min(1).max(MAX_AUDIENCES)

  export const LocalIssuer = z.strictObject({
    kind: z.literal("local"),
    issuer: z.url().max(2048),
    audiences: Audiences,
    jwks: z.strictObject({ keys: z.array(PublicSigningKey).min(1).max(MAX_KEYS) }),
    tenantDirectoryId: z.guid().nullable(),
    tenantClaim: ClaimName,
    userIdClaim: ClaimName.nullable(),
    allowedClientIds: z.array(z.string().min(1).max(256)).min(1).nullable(),
    requireAuthTime: z.boolean(),
  })
  export type LocalIssuer = z.infer<typeof LocalIssuer>

  export const EnterpriseIssuer = z.strictObject({
    kind: z.literal("enterprise"),
    provider: z.enum(PROVIDERS),
    discoveryUrl: z.url({ protocol: /^https?$/ }).max(2048),
    audiences: Audiences,
    tenantDirectoryId: z.guid(),
    tenantClaim: ClaimName,
    userIdClaim: ClaimName.nullable(),
    requiredClaims: z.record(ClaimName, z.string().min(1).max(256)),
    requireAuthTime: z.boolean(),
  })
  export type EnterpriseIssuer = z.infer<typeof EnterpriseIssuer>

  export const IssuerList = z
    .array(z.discriminatedUnion("kind", [LocalIssuer, EnterpriseIssuer]))
    .min(1)
    .max(MAX_ISSUERS)

  export const SessionPolicy = z.strictObject({
    absoluteTimeoutHours: z.number().int().min(0).max(MAX_ABSOLUTE_TIMEOUT_HOURS),
  })
  export type SessionPolicy = z.infer<typeof SessionPolicy>

  export const CONSOLE_ASSERTION_KID_PREFIX = "ca1-"
  const MAX_CONSOLE_ASSERTION_KEYS = 4

  export const ConsoleAssertionKey = PublicSigningKey.extend({
    kid: z.string().regex(/^ca1-[A-Za-z0-9_-]{43}$/),
  })
  export type ConsoleAssertionKey = z.infer<typeof ConsoleAssertionKey>

  export const ConsoleAssertionKeys = z.strictObject({
    keys: z.array(ConsoleAssertionKey).min(1).max(MAX_CONSOLE_ASSERTION_KEYS),
  })
  export type ConsoleAssertionKeys = z.infer<typeof ConsoleAssertionKeys>

  export const Logging = LoggingSettings.LevelOnly
  export type Logging = z.infer<typeof Logging>

  export const Document = z.strictObject({
    revision: z.string().regex(/^[0-9a-f]{64}$/),
    issuers: IssuerList,
    sessionPolicy: SessionPolicy,
    devicePolicy: DevicePolicy.optional(),
    consoleAssertionKeys: ConsoleAssertionKeys.optional(),
    logging: Logging.optional(),
  })
  export type Document = z.infer<typeof Document>
}
