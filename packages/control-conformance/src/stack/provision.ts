import { randomBytes } from "node:crypto"
import { z } from "zod"
import { ENTERPRISE_KEY_PREFIX } from "../activation/server"
import type { ControlCase } from "../case/schema"
import { fakeModelId, TITLE_MODEL_ID } from "../upstream/script"
import { ConsoleClient, pick } from "./console-client"
import { deploymentTenant } from "./services"
import type { StackState } from "./state"

export const LIVE_MODELS: Readonly<Record<ControlCase.Provider, string>> = {
  openai: "gpt-6-luna",
  anthropic: "claude-haiku-5-5",
}

export const LIVE_EMBEDDING_MODELS: Readonly<Partial<Record<ControlCase.Provider, string>>> = {
  openai: "text-embedding-3-small",
}

export const LIVE_KEY_ENV: Readonly<Record<ControlCase.Provider, string>> = {
  openai: "CONFORMANCE_OPENAI_API_KEY",
  anthropic: "CONFORMANCE_ANTHROPIC_API_KEY",
}

export const SCRIPTED_PROVIDER = "openai-compatible"
export const TITLE_MODEL_REF = `${SCRIPTED_PROVIDER}:${TITLE_MODEL_ID}`
const SCRIPTED_ALIASES: readonly ControlCase.ModelAlias[] = ["primary", "advisor", "thinking"]

const ModelRow = z.object({ id: z.string(), providerId: z.string(), modelId: z.string() }).passthrough()
const RoleRow = z.object({ id: z.string().uuid(), name: z.string(), isSystem: z.boolean().optional() }).passthrough()

function rows<T>(body: unknown, schema: z.ZodType<T>): T[] {
  const data = pick(body, "data")
  return z.array(schema).parse(Array.isArray(data) ? data : [])
}

function expectOk(status: number, what: string, body: unknown): void {
  if (status < 200 || status >= 300)
    throw new Error(`${what} failed with ${status}: ${JSON.stringify(body).slice(0, 400)}`)
}

export function upstreamBase(state: StackState, provider: ControlCase.Provider, mode: "scripted" | "relay"): string {
  const port = mode === "scripted" ? state.ports.upstream : state.ports.relay
  return provider === "openai" ? `http://127.0.0.1:${port}/openai/v1` : `http://127.0.0.1:${port}/anthropic`
}

const CreatedModel = z.object({ data: z.object({ id: z.string().min(1) }).passthrough() }).passthrough()

async function ensureModel(
  client: ConsoleClient,
  providerId: string,
  modelId: string,
  providerConfig: Record<string, string>,
): Promise<string> {
  const existing = rows((await client.call("GET", "/api/v1/models")).body, ModelRow).find(
    (row) => row.providerId === providerId && row.modelId === modelId,
  )
  if (existing !== undefined) {
    const updated = await client.call("PATCH", `/api/v1/models/${existing.id}`, { providerConfig, enabled: true })
    expectOk(updated.status, `updating model ${providerId}:${modelId}`, updated.body)
    return existing.id
  }
  const created = await client.call("POST", "/api/v1/models", { providerId, modelId, enabled: true, providerConfig })
  expectOk(created.status, `creating model ${providerId}:${modelId}`, created.body)
  const parsed = CreatedModel.safeParse(created.body)
  if (!parsed.success) throw new Error(`creating model ${providerId}:${modelId} answered without an id`)
  return parsed.data.data.id
}

export type ProvisionedModels = {
  readonly refs: Readonly<Record<string, string>>
  readonly configIds: Readonly<Record<string, string>>
}

export function modelConfigPreset(alias: string): string {
  return `${alias}ModelConfigId`
}

export function modelPresets(configIds: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(Object.entries(configIds).map(([alias, id]) => [modelConfigPreset(alias), id]))
}

export async function ensureScriptedModels(client: ConsoleClient, state: StackState): Promise<ProvisionedModels> {
  const providerConfig = {
    apiKey: `fake-${randomBytes(12).toString("hex")}`,
    baseURL: upstreamBase(state, "openai", "scripted"),
  }
  const refs: Record<string, string> = {}
  const configIds: Record<string, string> = {}
  for (const alias of SCRIPTED_ALIASES) {
    configIds[alias] = await ensureModel(client, SCRIPTED_PROVIDER, fakeModelId(alias), providerConfig)
    refs[alias] = `${SCRIPTED_PROVIDER}:${fakeModelId(alias)}`
  }
  await ensureModel(client, SCRIPTED_PROVIDER, TITLE_MODEL_ID, providerConfig)
  return { refs, configIds }
}

export async function ensureLiveEmbeddingModel(
  client: ConsoleClient,
  state: StackState,
  provider: ControlCase.Provider,
  apiKey: string,
): Promise<string | null> {
  const modelId = LIVE_EMBEDDING_MODELS[provider]
  if (modelId === undefined) return null
  await ensureModel(client, provider, modelId, { apiKey, baseURL: upstreamBase(state, provider, "relay") })
  return `${provider}:${modelId}`
}

export async function ensureLiveModel(
  client: ConsoleClient,
  state: StackState,
  provider: ControlCase.Provider,
  apiKey: string,
): Promise<{ readonly ref: string; readonly configId: string }> {
  const configId = await ensureModel(client, provider, LIVE_MODELS[provider], {
    apiKey,
    baseURL: upstreamBase(state, provider, "relay"),
  })
  return { ref: `${provider}:${LIVE_MODELS[provider]}`, configId }
}

const PERSONA_NAME = "conformance-assistant"
export function personaPermission(allowedTools: readonly string[]): Record<string, "allow" | "deny"> {
  return { "*": "deny", ...Object.fromEntries(allowedTools.map((tool) => [tool, "allow" as const])) }
}
export function mcpToolGlobs(serverNames: readonly string[]): string[] {
  return [...new Set(serverNames)].sort().map((name) => `${name}_*`)
}
export function pluginToolGlobs(pluginNames: readonly string[]): string[] {
  return mcpToolGlobs(pluginNames)
}
const PersonaRow = z.object({ id: z.string(), name: z.string() }).passthrough()

export async function ensurePersona(client: ConsoleClient, allowedTools: readonly string[] = []): Promise<void> {
  await upsertPersona(client, personaPermission(allowedTools))
  const pinned = await client.call("PATCH", "/api/v1/tenant", { defaultPersonaName: PERSONA_NAME })
  expectOk(pinned.status, "making the conformance persona the organisation default", pinned.body)
}

async function upsertPersona(client: ConsoleClient, permission: Record<string, "allow" | "deny">): Promise<void> {
  const existing = rows((await client.call("GET", "/api/v1/personas")).body, PersonaRow).find(
    (row) => row.name === PERSONA_NAME,
  )
  if (existing !== undefined) {
    const updated = await client.call("PATCH", `/api/v1/personas/${existing.id}`, { permission })
    expectOk(updated.status, "updating the conformance persona", updated.body)
    return
  }
  const created = await client.call("POST", "/api/v1/personas", {
    name: PERSONA_NAME,
    description: "Default persona for control conformance traffic. It offers no gateway tools.",
    mode: "primary",
    prompt: "You are a concise assistant. Answer briefly.",
    permission,
  })
  expectOk(created.status, "creating the conformance persona", created.body)
}

export const ENGINE_PERSONA = "conformance-engine"

export async function ensureEnginePersona(client: ConsoleClient): Promise<void> {
  const existing = rows((await client.call("GET", "/api/v1/personas")).body, PersonaRow).find(
    (row) => row.name === ENGINE_PERSONA,
  )
  if (existing !== undefined) {
    const realigned = await client.call("PATCH", `/api/v1/personas/${existing.id}`, { permission: {} })
    expectOk(realigned.status, "clearing the engine conformance persona's own permissions", realigned.body)
    return
  }
  const created = await client.call("POST", "/api/v1/personas", {
    name: ENGINE_PERSONA,
    description:
      "Persona for engine control conformance traffic. Its own permissions allow everything, so only the console policy under test decides.",
    mode: "primary",
    prompt: "You are a concise coding assistant. Use tools when asked.",
  })
  expectOk(created.status, "creating the engine conformance persona", created.body)
}

export async function userRoleId(client: ConsoleClient): Promise<string> {
  const role = rows((await client.call("GET", "/api/v1/roles")).body, RoleRow).find((row) => row.name === "User")
  if (role === undefined) throw new Error("the built-in User role was not found")
  return role.id
}

export const BUILT_IN_ROLE_PRESETS = {
  userRoleId: "User",
  developerRoleId: "Developer",
  globalAdministratorRoleId: "Global Administrator",
} as const

const UserRow = z.object({ id: z.string().uuid(), email: z.string(), isOwner: z.boolean().optional() }).passthrough()

export function consolePresetsFrom(
  roles: readonly z.infer<typeof RoleRow>[],
  users: readonly z.infer<typeof UserRow>[],
): Record<string, string> {
  const roleIds = Object.entries(BUILT_IN_ROLE_PRESETS).map(([preset, name]) => {
    const role = roles.find((row) => row.name === name && row.isSystem === true)
    if (role === undefined) throw new Error(`the built-in ${name} role was not found`)
    return [preset, role.id] as const
  })
  const owner = users.find((row) => row.isOwner === true)
  if (owner === undefined) throw new Error("the console owner account was not found")
  return Object.fromEntries([...roleIds, ["ownerUserId", owner.id]])
}

export async function consolePresets(client: ConsoleClient): Promise<Record<string, string>> {
  const roles = rows((await client.call("GET", "/api/v1/roles")).body, RoleRow)
  const users = rows((await client.call("GET", "/api/v1/users")).body, UserRow)
  return consolePresetsFrom(roles, users)
}

export const DEFAULT_KEY_LIFETIME_HOURS = 14 * 24

export async function createIntegrationKey(
  client: ConsoleClient,
  roleId: string,
  modelRefs: readonly string[],
): Promise<string> {
  const result = await client.call("POST", "/api/v1/integration-access-keys", {
    label: `conformance ${new Date().toISOString()}`,
    roleIds: [roleId],
    allowedModelIds: [...modelRefs],
    expiresInHours: DEFAULT_KEY_LIFETIME_HOURS,
    rateLimitRpm: 10_000,
    allowClientDeclaredTools: true,
  })
  expectOk(result.status, "creating the integration key", result.body)
  const token = pick(result.body, "data.plaintextToken")
  if (typeof token !== "string" || !token.startsWith("igk_"))
    throw new Error("the integration key response carried no token")
  return token
}

async function licenceAction(client: ConsoleClient, name: string, fields: Record<string, string>): Promise<void> {
  const result = await client.action("/license", name, fields)
  const type = pick(result.body, "type")
  if (result.status >= 400 || type === "failure" || type === "error") {
    throw new Error(`licence action ${name} failed with ${result.status}: ${JSON.stringify(result.body).slice(0, 400)}`)
  }
}

export async function deactivateLicence(client: ConsoleClient): Promise<void> {
  await licenceAction(client, "deactivate", {})
}

export async function setLicence(
  client: ConsoleClient,
  state: StackState,
  target: "community" | "enterprise",
): Promise<void> {
  const before = await deploymentTenant(state)
  if (before === null) throw new Error("the deployment tenant does not exist yet")
  if (before.licensed && before.tier === target) return
  if (target === "community") {
    if (before.licensed) await licenceAction(client, "deactivate", {})
    await licenceAction(client, "activateCommunity", {})
  } else {
    await licenceAction(client, "activate", { licenseKey: `${ENTERPRISE_KEY_PREFIX}${randomBytes(8).toString("hex")}` })
  }
  const after = await deploymentTenant(state)
  if (after?.tier !== target || !after.licensed) throw new Error(`the console did not switch to the ${target} licence`)
}
