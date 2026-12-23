import { z } from "zod"
import { and, eq } from "drizzle-orm"
import { db } from "#db"
import {
  identityProviderTable,
  llmConfigTable,
  loggingSettingsTable,
  mailSettingsTable,
  networkProxySettingsTable,
  tenantTable,
} from "#schema"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { AppDefaultAgents } from "@vindcom/platform-core/schemas/app-default-agents"
import { LoggingSettings } from "@vindcom/platform-core/schemas/logging-settings"
import { MailSettings } from "@vindcom/platform-core/schemas/mail-settings"
import { NetworkProxy } from "@vindcom/platform-core/schemas/network-proxy"
import { isGatewaySupportedProvider } from "@vindcom/platform-core/security/gateway-providers"
import { nowMs } from "@vindcom/admin-console-core/clock"
import { requireRole, validateCsrf, type AuthContext } from "../../auth"
import { ConfigPublisher } from "../../config-publisher"
import { loadMailSettings, saveMailSettings } from "../../email/mail-settings-store"
import { resolveAdminActor } from "../../enrollment/admin-actor"
import { allRecentPollersSupportLogging, readGatewayPollers } from "../../enrollment/gateway-pollers"
import { loadUserKeyPolicy } from "../../enrollment/user-key-policy"
import { requireIdentityProviderLicence } from "../../identity-provider-licence"
import { IdentityProviderInput } from "../../identity-provider-schema"
import { IdentityProviderStore } from "../../identity-provider-store"
import { getEffectiveLicenseContext } from "../../license-features"
import { modelOptionsToStore } from "../../license-guard-pure"
import { assertModelWriteAllowed } from "../../license-models-guard"
import { UNSUPPORTED_PROVIDER_MESSAGE, validateProviderConfig } from "../../llm-config-validator"
import { loadLoggingSettings, saveLoggingSettings } from "../../logging-settings"
import { ModelConfigUpdate } from "../../model-config-update"
import { loadNetworkProxySettings, saveNetworkProxySettings } from "../../network-proxy-settings"
import { readTenantField } from "../../secret-fields"
import { TenantSettingsUpdate, selectTenantSettings, updateTenantSettings } from "../../tenant-settings-update"
import { ConsoleRestore } from "../target"

const ModelKey = z.string().uuid()

const MODEL_FIELDS = ["providerId", "modelId", "modelType", "enabled", "allowedRoleIds", "pricing", "modelOptions"] as const

const IDENTITY_PROVIDER_FIELDS = [
  "provider",
  "adminClientId",
  "agentClientIds",
  "webuiClientId",
  "additionalAudiences",
  "tenantDirectoryId",
  "domain",
  "discoveryUrl",
  "scopes",
  "claimUserId",
  "claimEmail",
  "claimGroups",
  "enabled",
] as const

const IDENTITY_PROVIDER_KEY = "singleton"

const EMAIL_FIELDS = ["enabled", "host", "port", "security", "username", "fromAddress", "replyTo"] as const

const NETWORK_PROXY_FIELDS = ["enabled", "url", "bypass", "shareCredentialsWithTools", "proxyResolvesNames"] as const

const LOGGING_FIELDS = ["level", "components", "debugUntil"] as const

const TENANT_FIELDS = [
  "name",
  "enabled",
  "configTtlHours",
  "consoleIdleTimeoutMinutes",
  "consoleAbsoluteTimeoutHours",
  "agentIdleTimeoutMinutes",
  "agentAbsoluteTimeoutHours",
  "pciMode",
  "defaultPersonaName",
  "consoleAssistantPersonaName",
  "disabledNativeAgents",
  "defaultAgents",
] as const

export const WEBUI_CLIENT_STEP_UP_MESSAGE =
  "Changing the WebUI client needs the owner's password while enrolled-device mode is enforced, so it cannot be restored from the history. Change it on the Identity Provider page."

function withCsrf(permission: string): ConsoleRestore.Target["authorize"] {
  return async (request) => {
    const auth = await requireRole(request, permission)
    if (auth.session) validateCsrf(request, auth.session)
    return auth
  }
}

function isRefusedInput(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status === 400
}

async function refusingInvalid<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (error) {
    if (isRefusedInput(error)) throw ConsoleRestore.invalid(error.message, { code: error.code ?? "invalid" })
    throw error
  }
}

function tenantSetting(actor: AuthContext, resourceKey: string): string {
  if (resourceKey !== actor.tenantId) {
    throw new ApiError(409, "This version belongs to another deployment setting", "restore_unsupported")
  }
  return actor.tenantId
}

function nullToUndefined(value: unknown): unknown {
  return value === null ? undefined : value
}

function modelKey(resourceKey: string): string {
  const parsed = ModelKey.safeParse(resourceKey)
  if (!parsed.success) throw new ApiError(409, "This version names no model to restore", "restore_unsupported")
  return parsed.data
}

async function selectModel(tenantId: string, id: string) {
  const [row] = await db()
    .select()
    .from(llmConfigTable)
    .where(and(eq(llmConfigTable.id, id), eq(llmConfigTable.tenantId, tenantId)))
    .limit(1)
  return row ?? null
}

function storedOptions(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? { ...value } : {}
}

async function applyModel(input: ConsoleRestore.Input): Promise<ConsoleRestore.Applied> {
  const tenantId = input.actor.tenantId
  const id = modelKey(input.resourceKey)
  const body = ConsoleRestore.parse(ModelConfigUpdate, ConsoleRestore.pickDefined(input.values, MODEL_FIELDS))
  if (body.providerId !== undefined && !isGatewaySupportedProvider(body.providerId)) {
    throw ConsoleRestore.invalid(UNSUPPORTED_PROVIDER_MESSAGE, { fields: ["providerId"] })
  }
  const existing = await selectModel(tenantId, id)
  if (!existing) throw ConsoleRestore.staleWrite()
  const providerConfig = await readTenantField<Record<string, unknown>>(
    existing.providerConfigEnc,
    tenantId,
    {},
    "llm_config.provider_config",
  )
  if (body.providerId !== undefined) validateProviderConfig(providerConfig, body.providerId)
  const license = await getEffectiveLicenseContext(tenantId)
  const submittedOptions = body.modelOptions ?? {}
  await assertModelWriteAllowed(license, tenantId, {
    enabled: body.enabled ?? existing.enabled,
    providerConfig,
    pricing: body.pricing ?? existing.pricing,
    modelOptions: submittedOptions,
    isUpdate: true,
    existingEnabled: existing.enabled,
  })
  const { providerConfig: _ignored, modelOptions, ...columns } = body
  const options =
    modelOptions === undefined
      ? {}
      : { modelOptions: modelOptionsToStore(license, storedOptions(existing.modelOptions), modelOptions) }
  const [updated] = await db()
    .update(llmConfigTable)
    .set({ ...columns, ...options })
    .where(and(eq(llmConfigTable.id, id), eq(llmConfigTable.tenantId, tenantId)))
    .returning()
  if (!updated) throw ConsoleRestore.staleWrite()
  return { before: existing, after: updated }
}

const models: ConsoleRestore.Target = {
  resource: "models",
  authorize: ConsoleRestore.permission("manage_ai"),
  fields: MODEL_FIELDS,
  secretFields: ["providerConfig"],
  recreate: false,
  current: async (tenantId, resourceKey) => {
    const id = modelKey(resourceKey)
    await ConsoleRestore.lockRows(
      llmConfigTable,
      and(eq(llmConfigTable.id, id), eq(llmConfigTable.tenantId, tenantId)),
    )
    return selectModel(tenantId, id)
  },
  apply: applyModel,
  publish: async (tenantId) => {
    await ConfigPublisher.publishConfigChanged(tenantId, "models")
  },
}

async function identityProviderRow() {
  const [row] = await db()
    .select()
    .from(identityProviderTable)
    .where(eq(identityProviderTable.singleton, true))
    .limit(1)
  return row ?? null
}

type IdentityProviderRow = NonNullable<Awaited<ReturnType<typeof identityProviderRow>>>

function identityProviderInput(row: IdentityProviderRow, values: ConsoleRestore.Values): Record<string, unknown> {
  const restored = ConsoleRestore.pickDefined(values, IDENTITY_PROVIDER_FIELDS)
  const merged: Record<string, unknown> = {
    ...Object.fromEntries(IDENTITY_PROVIDER_FIELDS.map((field) => [field, row[field]])),
    ...restored,
  }
  return Object.fromEntries(Object.entries(merged).map(([field, value]) => [field, nullToUndefined(value)]))
}

function nullify(value: string | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

async function refuseUnconfirmedWebuiChange(tenantId: string, before: string | null, after: string | null) {
  if (before === after) return
  if ((await loadUserKeyPolicy(tenantId)).requireEnrolledDeviceMode !== "enforce") return
  throw new ApiError(409, WEBUI_CLIENT_STEP_UP_MESSAGE, "restore_needs_step_up")
}

async function applyIdentityProvider(input: ConsoleRestore.Input): Promise<ConsoleRestore.Applied> {
  if (input.resourceKey !== IDENTITY_PROVIDER_KEY) {
    throw new ApiError(409, "This version names no identity provider to restore", "restore_unsupported")
  }
  const existing = await identityProviderRow()
  if (!existing) throw ConsoleRestore.staleWrite()
  const body = ConsoleRestore.parse(IdentityProviderInput, identityProviderInput(existing, input.values))
  const webuiClientId = body.webuiClientId ?? null
  await refuseUnconfirmedWebuiChange(input.actor.tenantId, existing.webuiClientId ?? null, webuiClientId)
  const values = {
    singleton: true,
    provider: body.provider,
    adminClientId: body.adminClientId,
    adminClientSecretEnc: existing.adminClientSecretEnc ?? null,
    agentClientIds: body.agentClientIds,
    webuiClientId,
    webuiClientSecretEnc: webuiClientId && existing.webuiClientId === webuiClientId ? existing.webuiClientSecretEnc : null,
    additionalAudiences: body.additionalAudiences,
    tenantDirectoryId: nullify(body.tenantDirectoryId),
    domain: nullify(body.domain),
    discoveryUrl: nullify(body.discoveryUrl),
    scopes: nullify(body.scopes),
    claimUserId: nullify(body.claimUserId),
    claimEmail: nullify(body.claimEmail),
    claimGroups: nullify(body.claimGroups),
    enabled: body.enabled,
    updatedAt: new Date(),
  }
  await db().update(identityProviderTable).set(values).where(eq(identityProviderTable.singleton, true))
  const stored = await identityProviderRow()
  if (!stored) throw ConsoleRestore.staleWrite()
  const webuiClientChanged = (existing.webuiClientId ?? null) !== webuiClientId
  return { before: existing, after: stored, ...(webuiClientChanged ? { details: { webuiClientChanged: true } } : {}) }
}

const identityProvider: ConsoleRestore.Target = {
  resource: "identity-provider",
  authorize: async (request) => {
    const auth = await requireRole(request, "manage_platform")
    await requireIdentityProviderLicence()
    return auth
  },
  fields: IDENTITY_PROVIDER_FIELDS,
  secretFields: ["adminClientSecret", "webuiClientSecret"],
  recreate: false,
  current: async () => {
    await ConsoleRestore.lockRows(identityProviderTable, eq(identityProviderTable.singleton, true))
    return identityProviderRow()
  },
  apply: applyIdentityProvider,
  publish: async () => {
    await IdentityProviderStore.refresh()
    await ConfigPublisher.publishIdentityProviderChanged()
  },
}

async function applyEmail(input: ConsoleRestore.Input): Promise<ConsoleRestore.Applied> {
  const tenantId = tenantSetting(input.actor, input.resourceKey)
  const current = await loadMailSettings(tenantId)
  const update = ConsoleRestore.parse(MailSettings.Update, {
    enabled: current.enabled,
    host: current.host,
    port: current.port,
    security: current.security,
    username: current.username,
    fromAddress: current.fromAddress,
    replyTo: current.replyTo,
    ...ConsoleRestore.pickDefined(input.values, EMAIL_FIELDS),
  })
  const actor = await resolveAdminActor(input.actor)
  const saved = await refusingInvalid(() => saveMailSettings(tenantId, update, actor.userUuid))
  return { before: saved.before, after: saved.after }
}

const emailSettings: ConsoleRestore.Target = {
  resource: "email_settings",
  authorize: withCsrf("manage_platform"),
  fields: EMAIL_FIELDS,
  secretFields: ["password"],
  recreate: false,
  current: async (tenantId) => {
    await ConsoleRestore.lockRows(mailSettingsTable, eq(mailSettingsTable.tenantId, tenantId))
    return loadMailSettings(tenantId)
  },
  apply: applyEmail,
  publish: async () => {},
}

async function applyNetworkProxy(input: ConsoleRestore.Input): Promise<ConsoleRestore.Applied> {
  const tenantId = tenantSetting(input.actor, input.resourceKey)
  const current = await loadNetworkProxySettings(tenantId)
  const update = ConsoleRestore.parse(NetworkProxy.Update, {
    enabled: current.enabled,
    url: current.url,
    bypass: current.bypass,
    shareCredentialsWithTools: current.shareCredentialsWithTools,
    proxyResolvesNames: current.proxyResolvesNames,
    ...ConsoleRestore.pickDefined(input.values, NETWORK_PROXY_FIELDS),
  })
  const actor = await resolveAdminActor(input.actor)
  const saved = await refusingInvalid(() => saveNetworkProxySettings(tenantId, update, actor.userUuid))
  return { before: saved.before, after: saved.after }
}

const networkProxy: ConsoleRestore.Target = {
  resource: "network_proxy",
  authorize: withCsrf("manage_platform"),
  fields: NETWORK_PROXY_FIELDS,
  secretFields: ["credentials"],
  recreate: false,
  current: async (tenantId) => {
    await ConsoleRestore.lockRows(networkProxySettingsTable, eq(networkProxySettingsTable.tenantId, tenantId))
    return loadNetworkProxySettings(tenantId)
  },
  apply: applyNetworkProxy,
  publish: async (tenantId) => {
    await ConfigPublisher.publishConfigChanged(tenantId, "network-proxy")
  },
}

async function requireLoggingCapableGateways(update: LoggingSettings.Update, now: number): Promise<void> {
  if (update.level === null) return
  if (allRecentPollersSupportLogging(await readGatewayPollers(now), now)) return
  throw new ApiError(
    409,
    "A gateway that synced in the last ten minutes does not support console-managed log levels. Update the gateways and try again.",
    "logging_unsupported_by_gateway",
  )
}

async function applyLogging(input: ConsoleRestore.Input): Promise<ConsoleRestore.Applied> {
  const tenantId = tenantSetting(input.actor, input.resourceKey)
  const restored = ConsoleRestore.pickDefined(input.values, LOGGING_FIELDS)
  const update = ConsoleRestore.parse(
    LoggingSettings.Update,
    Object.fromEntries(Object.entries(restored).filter(([field, value]) => !(field === "debugUntil" && value === null))),
  )
  const now = nowMs()
  const issue = update.debugUntil === undefined ? undefined : LoggingSettings.debugUntilIssue(update.debugUntil, now)
  if (issue) throw ConsoleRestore.invalid(issue, { fields: ["debugUntil"] })
  await requireLoggingCapableGateways(update, now)
  const actor = await resolveAdminActor(input.actor)
  const saved = await saveLoggingSettings(tenantId, update, actor.userUuid)
  return { before: saved.before, after: saved.after }
}

const logging: ConsoleRestore.Target = {
  resource: "logging",
  authorize: withCsrf("manage_platform"),
  fields: LOGGING_FIELDS,
  secretFields: [],
  recreate: false,
  current: async (tenantId) => {
    await ConsoleRestore.lockRows(loggingSettingsTable, eq(loggingSettingsTable.tenantId, tenantId))
    return loadLoggingSettings(tenantId)
  },
  apply: applyLogging,
  publish: async (tenantId) => {
    await ConfigPublisher.publishConfigChanged(tenantId, "logging")
  },
}

function defaultAgentsUpdate(value: unknown): Record<string, string | null> {
  const stored = AppDefaultAgents.stored(value)
  return Object.fromEntries(AppDefaultAgents.APPS.map((app) => [app, stored[app] ?? null]))
}

function tenantUpdate(values: ConsoleRestore.Values): Record<string, unknown> {
  const restored = ConsoleRestore.pickDefined(values, TENANT_FIELDS)
  return "defaultAgents" in restored ? { ...restored, defaultAgents: defaultAgentsUpdate(restored.defaultAgents) } : restored
}

async function applyTenant(input: ConsoleRestore.Input): Promise<ConsoleRestore.Applied> {
  const tenantId = tenantSetting(input.actor, input.resourceKey)
  const body = ConsoleRestore.parse(TenantSettingsUpdate, tenantUpdate(input.values))
  const change = await refusingInvalid(() => updateTenantSettings(tenantId, body))
  if (!change) throw ConsoleRestore.staleWrite()
  return { before: change.previous, after: change.updated }
}

const tenant: ConsoleRestore.Target = {
  resource: "tenant",
  authorize: ConsoleRestore.permission("manage_platform"),
  fields: TENANT_FIELDS,
  secretFields: [],
  recreate: false,
  current: async (tenantId) => {
    await ConsoleRestore.lockRows(tenantTable, eq(tenantTable.id, tenantId))
    return selectTenantSettings(tenantId)
  },
  apply: applyTenant,
  publish: async (tenantId) => {
    await ConfigPublisher.publishConfigChanged(tenantId, "tenant")
  },
}

export const modelIdentityRestoreTargets: readonly ConsoleRestore.Target[] = [
  models,
  identityProvider,
  emailSettings,
  networkProxy,
  logging,
  tenant,
]
