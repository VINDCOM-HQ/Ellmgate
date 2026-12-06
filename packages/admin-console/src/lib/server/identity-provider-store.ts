import { eq } from "drizzle-orm"
import { Encryption } from "@vindcom/platform-core/security/encryption"
import { db } from "#db"
import { identityProviderTable } from "#schema"
import { env } from "#runtime-env"
import { isIdentityProviderActive, type GatewayIdentityProvider } from "./identity-provider-types"
import { webuiClientIdOf } from "./gateway-device-policy"
import {
  deploymentLicensesIdentityProvider,
  readIdentityProviderLicence,
} from "#lib/server/identity-provider-licence.ts"

export type IdentityProviderConfig = {
  provider: string
  adminClientId: string
  adminClientSecret: string | null
  agentClientIds: string[]
  webuiClientId: string | null
  webuiClientSecret: string | null
  additionalAudiences: string[]
  tenantDirectoryId: string | null
  domain: string | null
  discoveryUrl: string | null
  scopes: string | null
  claimUserId: string | null
  claimEmail: string | null
  claimGroups: string | null
  enabled: boolean
}

const CLEARED_SSO: Record<string, string | undefined> = {
  SSO_PROVIDER: undefined,
  SSO_CLIENT_ID: undefined,
  SSO_CLIENT_SECRET: undefined,
  SSO_TENANT_ID: undefined,
  SSO_DOMAIN: undefined,
  SSO_DISCOVERY_URL: undefined,
  SSO_SCOPES: undefined,
  SSO_CLAIM_USER_ID: undefined,
  SSO_CLAIM_EMAIL: undefined,
  SSO_CLAIM_GROUPS: undefined,
  SSO_ADDITIONAL_AUDIENCES: undefined,
  SSO_AGENT_CLIENT_IDS: undefined,
}

let cache: IdentityProviderConfig | null = null
let loaded = false
let licensed = false

let generation = 0

type IdentityProviderRow = typeof identityProviderTable.$inferSelect

async function selectRow(): Promise<IdentityProviderRow | undefined> {
  const [row] = await db()
    .select()
    .from(identityProviderTable)
    .where(eq(identityProviderTable.singleton, true))
    .limit(1)
  return row
}

async function toConfig(row: IdentityProviderRow | undefined): Promise<IdentityProviderConfig | null> {
  if (!row) return null
  const decrypt = (value: string | null) => (value ? Encryption.decrypt(value, env().ENCRYPTION_KEY) : null)
  const adminClientSecret = await decrypt(row.adminClientSecretEnc)
  const webuiClientSecret = await decrypt(row.webuiClientSecretEnc ?? null)
  return {
    provider: row.provider,
    adminClientId: row.adminClientId,
    adminClientSecret,
    agentClientIds: row.agentClientIds ?? [],
    webuiClientId: row.webuiClientId ?? null,
    webuiClientSecret,
    additionalAudiences: row.additionalAudiences ?? [],
    tenantDirectoryId: row.tenantDirectoryId,
    domain: row.domain,
    discoveryUrl: row.discoveryUrl,
    scopes: row.scopes,
    claimUserId: row.claimUserId,
    claimEmail: row.claimEmail,
    claimGroups: row.claimGroups,
    enabled: row.enabled,
  }
}

export namespace IdentityProviderStore {
  export async function refresh(): Promise<IdentityProviderConfig | null> {
    const started = ++generation
    const ssoLicensed = await deploymentLicensesIdentityProvider()
    try {
      const next = await toConfig(await selectRow())
      if (started !== generation) return cache
      cache = next
      licensed = ssoLicensed
      loaded = true
      return next
    } catch (error) {
      if (started === generation && !ssoLicensed) licensed = false
      throw error
    }
  }

  export async function isSaved(): Promise<boolean> {
    return (await selectRow()) !== undefined
  }

  export async function readForGateway(): Promise<GatewayIdentityProvider | null> {
    if (!(await readIdentityProviderLicence())) return null
    const [row] = await db()
      .select({
        provider: identityProviderTable.provider,
        adminClientId: identityProviderTable.adminClientId,
        agentClientIds: identityProviderTable.agentClientIds,
        webuiClientId: identityProviderTable.webuiClientId,
        additionalAudiences: identityProviderTable.additionalAudiences,
        tenantDirectoryId: identityProviderTable.tenantDirectoryId,
        domain: identityProviderTable.domain,
        discoveryUrl: identityProviderTable.discoveryUrl,
        claimUserId: identityProviderTable.claimUserId,
        enabled: identityProviderTable.enabled,
      })
      .from(identityProviderTable)
      .where(eq(identityProviderTable.singleton, true))
      .limit(1)
    if (!row) return null
    return {
      ...row,
      agentClientIds: row.agentClientIds ?? [],
      webuiClientId: row.webuiClientId ?? null,
      additionalAudiences: row.additionalAudiences ?? [],
    }
  }

  export function current(): IdentityProviderConfig | null {
    return cache
  }

  export function isLoaded(): boolean {
    return loaded
  }

  export function reset(): void {
    cache = null
    loaded = false
    licensed = false
    generation += 1
  }

  export function isLicensed(): boolean {
    return licensed
  }

  export function isSavedActive(): boolean {
    return isIdentityProviderActive(cache)
  }

  export function isConfigured(): boolean {
    return licensed && isIdentityProviderActive(cache)
  }

  export function ssoEnv(): Record<string, string | undefined> {
    return cache && licensed ? { ...CLEARED_SSO, ...toSsoEnvVars(cache) } : { ...CLEARED_SSO }
  }

  export function webuiClientId(): string | null {
    return cache && licensed ? webuiClientIdOf(cache) : null
  }

  export function webuiSsoEnv(): Record<string, string | undefined> | null {
    const webuiClientId = cache && licensed ? webuiClientIdOf(cache) : null
    if (!cache || !webuiClientId) return null
    return {
      ...CLEARED_SSO,
      ...toSsoEnvVars(cache),
      SSO_CLIENT_ID: webuiClientId,
      SSO_CLIENT_SECRET: cache.webuiClientSecret ?? undefined,
    }
  }

  export function toSsoEnvVars(config: IdentityProviderConfig): Record<string, string | undefined> {
    return {
      SSO_PROVIDER: config.provider,
      SSO_CLIENT_ID: config.adminClientId,
      SSO_CLIENT_SECRET: config.adminClientSecret ?? undefined,
      SSO_TENANT_ID: config.tenantDirectoryId ?? undefined,
      SSO_DOMAIN: config.domain ?? undefined,
      SSO_DISCOVERY_URL: config.discoveryUrl ?? undefined,
      SSO_SCOPES: config.scopes ?? undefined,
      SSO_CLAIM_USER_ID: config.claimUserId ?? undefined,
      SSO_CLAIM_EMAIL: config.claimEmail ?? undefined,
      SSO_CLAIM_GROUPS: config.claimGroups ?? undefined,
      SSO_ADDITIONAL_AUDIENCES: config.additionalAudiences.length ? config.additionalAudiences.join(",") : undefined,
      SSO_AGENT_CLIENT_IDS: config.agentClientIds.length ? config.agentClientIds.join(",") : undefined,
    }
  }
}
