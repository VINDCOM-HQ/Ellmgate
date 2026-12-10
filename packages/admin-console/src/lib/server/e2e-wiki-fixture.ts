import { and, eq } from "drizzle-orm"
import { License } from "@vindcom/platform-core/schemas/license"
import { buildFeatureAccessMap } from "@vindcom/platform-core/schemas/license-access"
import type { EffectiveLicenseContext } from "#lib/server/license-features.ts"
import { db } from "#db"
import { roleTable, tenantTable, userTable } from "#schema"
import { builtInRole } from "#lib/built-in-roles.ts"
import { SessionStore } from "#lib/server/session-store.ts"
import { generateAuditSigningKey } from "#lib/server/signing-secret.ts"

export const E2E_WIKI_FIXTURE_ENV = "E2E_WIKI_FIXTURE"

export const E2E_WIKI_COMMUNITY_TENANT_ID = "eeeeeeee-0000-4000-8000-e2e0000000c1"
export const E2E_WIKI_ENTERPRISE_TENANT_ID = "eeeeeeee-0000-4000-8000-e2e0000000e1"

export type E2eWikiFixtureRole = "community" | "enterprise"

export const E2E_WIKI_FIXTURE_GROUP = "e2e-wiki-knowledge-administrators"
export const E2E_WIKI_AI_FIXTURE_GROUP = "e2e-wiki-ai-administrators"

const FIXTURE_ROLES = [
  { name: "Knowledge Administrator", group: E2E_WIKI_FIXTURE_GROUP },
  { name: "AI Administrator", group: E2E_WIKI_AI_FIXTURE_GROUP },
] as const

export type E2eWikiFixtureRequest = {
  role: E2eWikiFixtureRole
  worker?: number
  withAiAdministrator?: boolean
}

const FIXTURE_NODE_ENVS: ReadonlySet<string> = new Set(["development", "test"])

type FixtureEnvironment = Readonly<Record<string, string | undefined>>

function fixtureFlagSet(environment: FixtureEnvironment): boolean {
  return environment[E2E_WIKI_FIXTURE_ENV] === "1"
}

export function isE2eWikiFixtureEnabled(environment: FixtureEnvironment = process.env): boolean {
  return fixtureFlagSet(environment) && FIXTURE_NODE_ENVS.has(environment.NODE_ENV ?? "")
}

export function assertE2eWikiFixtureBootSafe(environment: FixtureEnvironment = process.env): void {
  if (fixtureFlagSet(environment) && environment.NODE_ENV === "production") {
    throw new Error(`${E2E_WIKI_FIXTURE_ENV}=1 must not be set when NODE_ENV=production; refusing to start`)
  }
}

export function isE2eWikiFixtureTenant(tenantId: string): boolean {
  return tenantId === E2E_WIKI_COMMUNITY_TENANT_ID || tenantId === E2E_WIKI_ENTERPRISE_TENANT_ID
}

function fixtureContext(tier: "community" | "enterprise"): EffectiveLicenseContext {
  const features = { ...License.DEFAULT_FEATURES[tier] }
  const base = {
    tier,
    status: "active",
    enforced: false,
    licensed: true,
    lastCheckAt: new Date(),
    expiresAt: null,
    gracePeriodUntil: null,
    features,
  }
  return {
    ...base,
    featureAccess: buildFeatureAccessMap({
      tier: base.tier,
      enforced: base.enforced,
      licensed: base.licensed,
      features: base.features,
    }),
  }
}

export function resolveE2eWikiFixtureLicense(tenantId: string): EffectiveLicenseContext | null {
  if (!isE2eWikiFixtureEnabled()) return null
  if (tenantId === E2E_WIKI_COMMUNITY_TENANT_ID) return fixtureContext("community")
  if (tenantId === E2E_WIKI_ENTERPRISE_TENANT_ID) return fixtureContext("enterprise")
  return null
}

async function ensureFixtureUser(tenantId: string, subject: string, email: string, displayName: string): Promise<number> {
  await db()
    .insert(userTable)
    .values({
      tenantId,
      entraObjectId: subject,
      idpUserId: subject,
      email,
      displayName,
      authSource: "local",
      enabled: true,
    })
    .onConflictDoNothing()
  const [user] = await db()
    .select({ credentialVersion: userTable.credentialVersion })
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), eq(userTable.idpUserId, subject)))
    .limit(1)
  if (!user) throw new Error("the wiki e2e fixture user could not be provisioned")
  return user.credentialVersion
}

async function ensureFixtureConsoleRoles(tenantId: string): Promise<void> {
  const { encrypted: auditSigningKeyEnc } = await generateAuditSigningKey()
  await db()
    .insert(tenantTable)
    .values({
      id: tenantId,
      name: `E2E wiki fixture ${tenantId}`,
      slug: `e2e-wiki-${tenantId}`,
      entraDirectoryId: tenantId,
      idpType: "oidc",
      idpDirectoryId: tenantId,
      auditSigningKeyEnc,
    })
    .onConflictDoNothing()
  for (const fixtureRole of FIXTURE_ROLES) {
    const definition = builtInRole(fixtureRole.name)
    if (!definition) throw new Error(`built-in role ${fixtureRole.name} is not defined`)
    await db()
      .insert(roleTable)
      .values({
        tenantId,
        name: definition.name,
        applicability: "explicit_groups",
        idpGroupIds: [fixtureRole.group],
        entraGroupIds: [fixtureRole.group],
        permissions: { ...definition.permissions },
        isSystem: true,
      })
      .onConflictDoNothing()
  }
}

export function e2eWikiFixtureGroups(request: E2eWikiFixtureRequest): string[] {
  return request.withAiAdministrator ? [E2E_WIKI_FIXTURE_GROUP, E2E_WIKI_AI_FIXTURE_GROUP] : [E2E_WIKI_FIXTURE_GROUP]
}

export type E2eWikiFixtureIdentity = {
  subject: string
  email: string
  displayName: string
}

function identitySuffix(request: E2eWikiFixtureRequest): string {
  const ai = request.withAiAdministrator ? "-ai" : ""
  const worker = request.worker === undefined ? "" : `-w${request.worker}`
  return `${ai}${worker}`
}

export function e2eWikiFixtureIdentity(request: E2eWikiFixtureRequest): E2eWikiFixtureIdentity {
  const suffix = identitySuffix(request)
  return {
    subject: `e2e-wiki-${request.role}-user${suffix}`,
    email: `e2e-wiki-${request.role}${suffix}@example.test`,
    displayName: `E2E Wiki ${request.role}${suffix.replaceAll("-", " ")}`,
  }
}

export async function mintE2eWikiFixtureSession(request: E2eWikiFixtureRequest): Promise<{
  sessionId: string
  csrfToken: string
  tenantId: string
  role: E2eWikiFixtureRole
  enterprise: boolean
}> {
  if (!isE2eWikiFixtureEnabled()) {
    throw new Error(
      `${E2E_WIKI_FIXTURE_ENV}=1 and a development or test NODE_ENV are required to mint wiki e2e fixture sessions`,
    )
  }
  const { role } = request
  const tenantId = role === "community" ? E2E_WIKI_COMMUNITY_TENANT_ID : E2E_WIKI_ENTERPRISE_TENANT_ID
  await ensureFixtureConsoleRoles(tenantId)
  const { subject, email, displayName } = e2eWikiFixtureIdentity(request)
  const credentialVersion = await ensureFixtureUser(tenantId, subject, email, displayName)
  const session = await SessionStore.create({
    tenantId,
    userId: subject,
    email,
    displayName,
    credentialVersion,
    groups: e2eWikiFixtureGroups(request),
    directoryId: tenantId,
    idpType: "local",
    idpToken: "e2e-wiki-fixture-token",
    idpTokenExp: Math.floor(Date.now() / 1000) + 3600,
    refreshToken: null,
    clientIp: "127.0.0.1",
  })
  const license = resolveE2eWikiFixtureLicense(tenantId)
  return {
    sessionId: session.id,
    csrfToken: session.csrfToken,
    tenantId,
    role,
    enterprise: license?.tier === "enterprise",
  }
}
