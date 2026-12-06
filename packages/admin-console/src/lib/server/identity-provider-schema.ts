import { z } from "zod"
import { ClaimName, isMutableIdentityClaim, safeDiscoveryUrl } from "./gateway-trusted-issuers"
import { collidesWithReserved, isSharedWebuiClientId } from "./gateway-device-policy"

const PROVIDERS = ["entra", "google", "okta", "auth0", "keycloak", "oidc"] as const
const DOMAIN_PROVIDERS = new Set(["okta", "auth0", "keycloak"])
const SAFE_DOMAIN = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*(:\d{1,5})?(\/[A-Za-z0-9_~-]+(\.[A-Za-z0-9_~-]+)*)*$/

const Identifier = z.string().min(1).max(256)

const OptionalWebuiClientId = z
  .string()
  .max(512)
  .optional()
  .transform((value) => value?.trim() || undefined)
  .refine((value) => value === undefined || /^[!-~]{1,256}$/.test(value), "must be a client id without spaces")

const filled = (value: string | undefined): value is string => Boolean(value?.trim())

const bareDomain = (value: string) =>
  value
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "")

const OptionalClaim = z
  .string()
  .max(128)
  .optional()
  .refine((value) => !filled(value) || ClaimName.safeParse(value?.trim()).success, "must be a plain claim name")

const Base = z.strictObject({
  provider: z.enum(PROVIDERS),
  adminClientId: Identifier,
  adminClientSecret: z.string().max(2048).optional(),
  agentClientIds: z.array(Identifier).max(32).default([]),
  webuiClientId: OptionalWebuiClientId,
  webuiClientSecret: z.string().max(2048).optional(),
  password: z.string().max(512).optional(),
  additionalAudiences: z.array(Identifier).max(32).default([]),
  tenantDirectoryId: z.string().max(256).optional(),
  domain: z
    .string()
    .max(256)
    .optional()
    .refine((value) => !filled(value) || SAFE_DOMAIN.test(bareDomain(value ?? "")), "must be a host name"),
  discoveryUrl: z
    .string()
    .max(1024)
    .optional()
    .refine(
      (value) => !filled(value) || safeDiscoveryUrl(value?.trim() ?? "") !== null,
      "must be an https URL ending in /.well-known/openid-configuration",
    ),
  scopes: z.string().max(512).optional(),
  claimUserId: OptionalClaim.refine(
    (value) => !filled(value) || !isMutableIdentityClaim(value ?? ""),
    "must be an immutable subject claim such as sub or oid",
  ),
  claimEmail: OptionalClaim,
  claimGroups: OptionalClaim,
  enabled: z.boolean().default(false),
})

type BaseInput = z.infer<typeof Base>
type Issue = { path: keyof BaseInput; message: string }

function providerIssues(input: BaseInput): Issue[] {
  if (input.provider === "google" && !filled(input.domain)) {
    return [{ path: "domain", message: "Google requires the Workspace hosted domain" }]
  }
  if (DOMAIN_PROVIDERS.has(input.provider) && !filled(input.domain) && !filled(input.discoveryUrl)) {
    return [{ path: "domain", message: "a domain or discovery URL is required" }]
  }
  if (input.provider === "oidc" && !filled(input.discoveryUrl)) {
    return [{ path: "discoveryUrl", message: "a discovery URL is required" }]
  }
  return []
}

function audienceIssues(input: BaseInput): Issue[] {
  const admin = input.adminClientId.trim()
  const listsAdmin = (values: string[]) => values.some((value) => value.trim() === admin)
  const message = "the admin console client id must not be a gateway audience"
  const misuse: Issue[] = [
    ...(listsAdmin(input.agentClientIds) ? [{ path: "agentClientIds" as const, message }] : []),
    ...(listsAdmin(input.additionalAudiences) ? [{ path: "additionalAudiences" as const, message }] : []),
  ]
  if (misuse.length > 0) return misuse
  const audiences = [...input.agentClientIds, ...input.additionalAudiences].filter(filled)
  return audiences.length > 0
    ? []
    : [{ path: "agentClientIds", message: "at least one agent client id or additional audience is required" }]
}

function enabledIssues(input: BaseInput): Issue[] {
  const tenant = z.guid().safeParse(input.tenantDirectoryId?.trim()).success
    ? []
    : [{ path: "tenantDirectoryId" as const, message: "a tenant directory UUID is required" }]
  return [...tenant, ...providerIssues(input), ...audienceIssues(input)]
}

function webuiIssues(input: BaseInput): Issue[] {
  const webui = input.webuiClientId
  if (!webui) {
    return input.webuiClientSecret
      ? [{ path: "webuiClientSecret", message: "a WebUI client secret needs a WebUI client id" }]
      : []
  }
  return isSharedWebuiClientId(input, webui)
    ? [
        {
          path: "webuiClientId",
          message:
            "the WebUI client id must be its own app registration, not the console, an agent, an audience or a Community client",
        },
      ]
    : []
}

function reservedIssues(input: BaseInput): Issue[] {
  const message = "Ellmgate's own Community and console client ids cannot be used for the identity provider"
  return [
    ...(input.agentClientIds.some(collidesWithReserved) ? [{ path: "agentClientIds" as const, message }] : []),
    ...(input.additionalAudiences.some(collidesWithReserved)
      ? [{ path: "additionalAudiences" as const, message }]
      : []),
  ]
}

export const IdentityProviderInput = Base.superRefine((input, ctx) => {
  for (const issue of [...reservedIssues(input), ...webuiIssues(input)]) {
    ctx.addIssue({ code: "custom", path: [issue.path], message: issue.message })
  }
  if (!input.enabled) return
  for (const issue of enabledIssues(input)) {
    ctx.addIssue({ code: "custom", path: [issue.path], message: issue.message })
  }
})

export type IdentityProviderInput = z.infer<typeof IdentityProviderInput>
