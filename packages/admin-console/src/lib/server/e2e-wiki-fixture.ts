import { License } from "@vindcom/platform-core/schemas/license"
import { buildFeatureAccessMap } from "@vindcom/platform-core/schemas/license-access"
import type { EffectiveLicenseContext } from "#lib/server/license-features.ts"
import { db } from "#db"
import { roleTable, tenantTable } from "#schema"
import { builtInRole } from "#lib/built-in-roles.ts"
import { SessionStore } from "#lib/server/session-store.ts"
import { generateAuditSigningKey } from "#lib/server/signing-secret.ts"

export const E2E_WIKI_FIXTURE_ENV = "E2E_WIKI_FIXTURE"

export const E2E_WIKI_COMMUNITY_TENANT_ID = "eeeeeeee-0000-4000-8000-e2e0000000c1"
export const E2E_WIKI_ENTERPRISE_TENANT_ID = "eeeeeeee-0000-4000-8000-e2e0000000e1"

export type E2eWikiFixtureRole = "community" | "enterprise"

export const E2E_WIKI_FIXTURE_GROUP = "e2e-wiki-knowledge-administrators"

const FIXTURE_ROLE = "Knowledge Administrator"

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

async function ensureFixtureConsoleRole(tenantId: string): Promise<void> {
  const definition = builtInRole(FIXTURE_ROLE)
  if (!definition) throw new Error(`built-in role ${FIXTURE_ROLE} is not defined`)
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
  await db()
    .insert(roleTable)
    .values({
      tenantId,
      name: definition.name,
      applicability: "explicit_groups",
      idpGroupIds: [E2E_WIKI_FIXTURE_GROUP],
      entraGroupIds: [E2E_WIKI_FIXTURE_GROUP],
      permissions: { ...definition.permissions },
      isSystem: true,
    })
    .onConflictDoNothing()
}

export async function mintE2eWikiFixtureSession(role: E2eWikiFixtureRole): Promise<{
  sessionId: string
  csrfToken: string
  tenantId: string
  role: E2eWikiFixtureRole
  hiveMind: boolean
}> {
  if (!isE2eWikiFixtureEnabled()) {
    throw new Error(
      `${E2E_WIKI_FIXTURE_ENV}=1 and a development or test NODE_ENV are required to mint wiki e2e fixture sessions`,
    )
  }
  const tenantId = role === "community" ? E2E_WIKI_COMMUNITY_TENANT_ID : E2E_WIKI_ENTERPRISE_TENANT_ID
  await ensureFixtureConsoleRole(tenantId)
  const session = await SessionStore.create({
    tenantId,
    userId: `e2e-wiki-${role}-user`,
    email: `e2e-wiki-${role}@example.test`,
    displayName: `E2E Wiki ${role}`,
    groups: [E2E_WIKI_FIXTURE_GROUP],
    directoryId: tenantId,
    idpType: "oidc",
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
    hiveMind: license?.features.hiveMind === true,
  }
}
