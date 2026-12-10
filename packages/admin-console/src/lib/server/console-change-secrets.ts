import { Encryption } from "@vindcom/platform-core/security/encryption"
import { env } from "#runtime-env"
import { ConsoleChangeFields } from "./console-change-fields"
import { openTenantValue } from "./tenant-seal"

export type SecretOpener = (tenantId: string, ciphertext: string) => Promise<unknown>

export type SecretOpeners = Readonly<Record<string, Readonly<Record<string, SecretOpener>>>>

const deploymentKeyOpener: SecretOpener = async (_tenantId, ciphertext) =>
  Encryption.decrypt(ciphertext, env().ENCRYPTION_KEY)

export const CONSOLE_CHANGE_SECRET_OPENERS: SecretOpeners = {
  models: {
    providerConfigEnc: (tenantId, ciphertext) => openTenantValue("llm_config.provider_config", tenantId, ciphertext),
  },
  "mcp-servers": {
    secretsEnc: (tenantId, ciphertext) => openTenantValue("mcp_server.secrets", tenantId, ciphertext),
    headersEnc: (tenantId, ciphertext) => openTenantValue("mcp_server.headers", tenantId, ciphertext),
  },
  "declarative-plugins": {
    secretsEnc: (tenantId, ciphertext) => openTenantValue("declarative_plugin.secrets", tenantId, ciphertext),
  },
  "identity-provider": {
    adminClientSecretEnc: deploymentKeyOpener,
    webuiClientSecretEnc: deploymentKeyOpener,
  },
}

type Row = { readonly [key: string]: unknown }

function asRow(source: ConsoleChangeFields.Source): Row {
  return source as Row
}

async function opened(opener: SecretOpener, tenantId: string, ciphertext: string): Promise<string | null> {
  try {
    return ConsoleChangeFields.canonicalJson(await opener(tenantId, ciphertext))
  } catch {
    return null
  }
}

async function sameSecret(opener: SecretOpener, tenantId: string, before: unknown, after: unknown): Promise<boolean> {
  if (typeof before !== "string" || typeof after !== "string" || before === after) return false
  const [left, right] = await Promise.all([opened(opener, tenantId, before), opened(opener, tenantId, after)])
  return left !== null && left === right
}

export async function withoutResealedSecrets(
  resource: string,
  tenantId: string,
  before: ConsoleChangeFields.Source | null | undefined,
  after: ConsoleChangeFields.Source | null | undefined,
  openers: SecretOpeners = CONSOLE_CHANGE_SECRET_OPENERS,
): Promise<ConsoleChangeFields.Source | null | undefined> {
  const columns = openers[resource]
  if (!columns || !before || !after) return after
  const previous = asRow(before)
  const next = asRow(after)
  const resealed = await Promise.all(
    Object.entries(columns).map(async ([column, opener]) =>
      (await sameSecret(opener, tenantId, previous[column], next[column])) ? column : null,
    ),
  )
  const unchanged = resealed.filter((column): column is string => column !== null)
  if (unchanged.length === 0) return after
  return { ...next, ...Object.fromEntries(unchanged.map((column) => [column, previous[column]])) }
}
