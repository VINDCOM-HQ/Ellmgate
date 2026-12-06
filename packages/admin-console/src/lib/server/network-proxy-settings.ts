import { eq, sql } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { networkProxySettingsTable, tenantTable } from "#schema"
import { NetworkProxy } from "@vindcom/platform-core/schemas/network-proxy"
import { ApiError } from "#lib/server/api-utils.ts"
import { encryptTenantField, readTenantField } from "#lib/server/secret-fields.ts"
import { logger } from "#lib/server/server-logger.ts"

type TenantExecutor = Parameters<Parameters<typeof withTenantDbTransaction>[1]>[0]
type SettingsRow = typeof networkProxySettingsTable.$inferSelect

export type CredentialChange = "kept" | "replaced" | "cleared"

export type SavedNetworkProxy = {
  readonly before: NetworkProxy.Settings
  readonly after: NetworkProxy.Settings
  readonly credentials: CredentialChange
}

export const CREDENTIALS_REQUIRED_FOR_NEW_URL = "Enter the proxy credentials again when you change the proxy URL"

const UNCONFIGURED: NetworkProxy.Settings = {
  enabled: false,
  url: null,
  bypass: [],
  credentialsConfigured: false,
  shareCredentialsWithTools: false,
  proxyResolvesNames: false,
  updatedAt: null,
}

function storedBypass(value: unknown): string[] {
  const parsed = NetworkProxy.BypassList.safeParse(value)
  return parsed.success ? parsed.data : []
}

function storedUrl(value: string | null): string | null {
  if (value === null) return null
  const parsed = NetworkProxy.Url.safeParse(value)
  return parsed.success ? parsed.data : null
}

export function settingsFromRow(row: SettingsRow | undefined): NetworkProxy.Settings {
  if (!row) return UNCONFIGURED
  const url = storedUrl(row.url)
  return {
    enabled: row.enabled && url !== null,
    url,
    bypass: storedBypass(row.bypass),
    credentialsConfigured: row.credentialsEnc !== null,
    shareCredentialsWithTools: row.shareCredentialsWithTools,
    proxyResolvesNames: row.proxyResolvesNames,
    updatedAt: row.updatedAt.toISOString(),
  }
}

async function selectRow(tx: TenantExecutor, tenantId: string): Promise<SettingsRow | undefined> {
  const [row] = await tx
    .select()
    .from(networkProxySettingsTable)
    .where(eq(networkProxySettingsTable.tenantId, tenantId))
    .limit(1)
  return row
}

export async function loadNetworkProxySettings(tenantId: string): Promise<NetworkProxy.Settings> {
  return settingsFromRow(await withTenantDbTransaction(tenantId, (tx) => selectRow(tx, tenantId)))
}

function credentialChange(update: NetworkProxy.Update): CredentialChange {
  if (update.credentials === undefined) return "kept"
  return update.credentials === null ? "cleared" : "replaced"
}

function assertCredentialsFollowUrl(existing: SettingsRow | undefined, update: NetworkProxy.Update): void {
  const keepsCredentials = update.credentials === undefined && existing?.credentialsEnc
  if (keepsCredentials && storedUrl(existing.url) !== update.url) {
    throw new ApiError(400, CREDENTIALS_REQUIRED_FOR_NEW_URL, "proxy_credentials_required")
  }
}

export async function saveNetworkProxySettings(
  tenantId: string,
  update: NetworkProxy.Update,
  updatedBy: string | null,
): Promise<SavedNetworkProxy> {
  const change = credentialChange(update)
  const encrypted = update.credentials
    ? await encryptTenantField({ ...update.credentials }, tenantId, "network_proxy_settings.credentials")
    : null
  return withTenantDbTransaction(tenantId, async (tx) => {
    const existing = await selectRow(tx, tenantId)
    assertCredentialsFollowUrl(existing, update)
    const credentialsEnc = change === "kept" ? (existing?.credentialsEnc ?? null) : encrypted
    const values = {
      enabled: update.enabled,
      url: update.url,
      bypass: [...update.bypass],
      credentialsEnc,
      shareCredentialsWithTools: update.shareCredentialsWithTools ?? false,
      proxyResolvesNames: update.proxyResolvesNames ?? false,
      updatedBy,
    }
    await tx
      .insert(networkProxySettingsTable)
      .values({ tenantId, ...values })
      .onConflictDoUpdate({
        target: networkProxySettingsTable.tenantId,
        set: { ...values, updatedAt: new Date() },
      })
    await tx
      .update(tenantTable)
      .set({ updatedAt: sql`now()` })
      .where(eq(tenantTable.id, tenantId))
    const saved = await selectRow(tx, tenantId)
    if (!saved) throw new Error("Network proxy settings were not saved")
    return { before: settingsFromRow(existing), after: settingsFromRow(saved), credentials: change }
  })
}

async function storedCredentials(
  row: SettingsRow,
  tenantId: string,
): Promise<NetworkProxy.Credentials | undefined | null> {
  if (row.credentialsEnc === null) return undefined
  try {
    const decrypted = await readTenantField<unknown>(
      row.credentialsEnc,
      tenantId,
      null,
      "network_proxy_settings.credentials",
    )
    const parsed = NetworkProxy.Credentials.safeParse(decrypted)
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export async function loadAgentNetworkProxy(tenantId: string): Promise<NetworkProxy.Managed | undefined> {
  const row = await withTenantDbTransaction(tenantId, (tx) => selectRow(tx, tenantId))
  if (!row?.enabled || row.url === null) return undefined
  const credentials = await storedCredentials(row, tenantId)
  if (credentials === null) {
    logger.warn("network proxy credentials could not be read; the proxy is not delivered", { tenantId })
    return undefined
  }
  const shareCredentialsWithTools = credentials && row.shareCredentialsWithTools ? true : undefined
  const parsed = NetworkProxy.Managed.safeParse({
    url: row.url,
    bypass: row.bypass,
    credentials,
    shareCredentialsWithTools,
    proxyResolvesNames: row.proxyResolvesNames ? true : undefined,
  })
  if (!parsed.success) {
    logger.warn("stored network proxy settings are not valid; the proxy is not delivered", { tenantId })
    return undefined
  }
  return parsed.data
}
