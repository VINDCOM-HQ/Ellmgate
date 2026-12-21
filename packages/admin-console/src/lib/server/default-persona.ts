import { eq } from "drizzle-orm"
import { db } from "#db"
import { agentPersonaTable, tenantTable } from "#schema"
import { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"
import { AppDefaultAgents } from "@vindcom/platform-core/schemas/app-default-agents"
import { GATEWAY_PERSONA_COLUMNS, type GatewayPersonaRow } from "#lib/server/gateway-personas.ts"
import { EditionLimitState } from "#lib/server/edition-limit-state.ts"

export const ORGANISATION_DEFAULT_AGENT = ManagedConfigV2.BuiltInPrimaryAgents[0]

export type DefaultPersonaTenant = {
  readonly defaultPersonaName: string | null
  readonly consoleAssistantPersonaName: string | null
  readonly disabledNativeAgents: readonly string[]
  readonly defaultAgents: unknown
}

export type DefaultPersonaRow = {
  readonly id: string
  readonly name: string
  readonly prompt: string
  readonly mode: string
  readonly enabled: boolean
  readonly hidden: boolean | null
  readonly model: { providerId: string; modelId: string } | null
  readonly permission: Record<string, string | Record<string, string>> | null
}

const BUILT_IN_ORDER: readonly string[] = ManagedConfigV2.BuiltInPrimaryAgents

function fallbackRank(name: string): number {
  const index = BUILT_IN_ORDER.indexOf(name)
  return index === -1 ? 0 : index + 1
}

function byCodePoint(a: string, b: string): number {
  if (a === b) return 0
  return a < b ? -1 : 1
}

function byName(a: string, b: string): number {
  return byCodePoint(a.toLowerCase(), b.toLowerCase()) || byCodePoint(a, b)
}

function fallbackOrder(a: DefaultPersonaRow, b: DefaultPersonaRow): number {
  return fallbackRank(a.name) - fallbackRank(b.name) || byName(a.name, b.name)
}

const isPrimaryFacing = (mode: string): boolean => mode === "primary" || mode === "all"

function usable(row: DefaultPersonaRow, tenant: DefaultPersonaTenant): boolean {
  if (!row.enabled || row.hidden === true || !isPrimaryFacing(row.mode)) return false
  if (row.name === tenant.consoleAssistantPersonaName) return false
  const builtIn = (ManagedConfigV2.BuiltInAgents as readonly string[]).includes(row.name)
  return !(builtIn && tenant.disabledNativeAgents.includes(row.name))
}

function explicitOrganisationDefault(tenant: DefaultPersonaTenant): string | undefined {
  return tenant.defaultPersonaName?.trim() || undefined
}

export function defaultPersonaCandidates(
  tenant: DefaultPersonaTenant,
  app: AppDefaultAgents.App | undefined,
): string[] {
  const perApp = app ? AppDefaultAgents.stored(tenant.defaultAgents)[app] : undefined
  const organisation = explicitOrganisationDefault(tenant)
  return [...new Set([perApp, organisation].filter((name): name is string => Boolean(name)))]
}

export function chooseDefaultPersona<T extends DefaultPersonaRow>(
  tenant: DefaultPersonaTenant,
  rows: readonly T[],
  app: AppDefaultAgents.App | undefined,
): T | undefined {
  const eligible = rows.filter((row) => usable(row, tenant))
  const named = defaultPersonaCandidates(tenant, app)
    .map((name) => eligible.find((row) => row.name === name))
    .find((row) => row !== undefined)
  return named ?? [...eligible].sort(fallbackOrder)[0]
}

export function organisationDefaultName(
  tenant: DefaultPersonaTenant,
  rows: readonly DefaultPersonaRow[],
): string | undefined {
  return chooseDefaultPersona(tenant, rows, undefined)?.name
}

export function defaultToKeepWhenSeeding(
  tenant: DefaultPersonaTenant,
  existing: readonly DefaultPersonaRow[],
  seeded: readonly DefaultPersonaRow[],
): string | undefined {
  if (explicitOrganisationDefault(tenant)) return undefined
  const before = organisationDefaultName(tenant, existing)
  const after = organisationDefaultName(tenant, [...existing, ...seeded])
  return before !== undefined && before !== after ? before : undefined
}

export type DefaultPersonaInputs = {
  readonly tenant: DefaultPersonaTenant
  readonly rows: readonly GatewayPersonaRow[]
}

export async function loadDefaultPersonaInputs(tenantId: string): Promise<DefaultPersonaInputs | undefined> {
  const [tenantRows, rows, paused] = await Promise.all([
    db()
      .select({
        defaultPersonaName: tenantTable.defaultPersonaName,
        consoleAssistantPersonaName: tenantTable.consoleAssistantPersonaName,
        disabledNativeAgents: tenantTable.disabledNativeAgents,
        defaultAgents: tenantTable.defaultAgents,
      })
      .from(tenantTable)
      .where(eq(tenantTable.id, tenantId))
      .limit(1),
    db().select(GATEWAY_PERSONA_COLUMNS).from(agentPersonaTable).where(eq(agentPersonaTable.tenantId, tenantId)),
    EditionLimitState.pausedPersonaIds(tenantId),
  ])
  const tenant = tenantRows[0]
  if (!tenant) return undefined
  return {
    tenant: {
      defaultPersonaName: tenant.defaultPersonaName,
      consoleAssistantPersonaName: tenant.consoleAssistantPersonaName,
      disabledNativeAgents: tenant.disabledNativeAgents ?? [],
      defaultAgents: tenant.defaultAgents,
    },
    rows: EditionLimitState.withEffectiveEnabled(rows, paused).map((row) => ({
      ...row,
      permission: row.permission ?? null,
    })),
  }
}

export async function resolveDefaultPersona(
  tenantId: string,
  app: AppDefaultAgents.App | undefined,
): Promise<GatewayPersonaRow | undefined> {
  const inputs = await loadDefaultPersonaInputs(tenantId)
  return inputs ? chooseDefaultPersona(inputs.tenant, inputs.rows, app) : undefined
}
