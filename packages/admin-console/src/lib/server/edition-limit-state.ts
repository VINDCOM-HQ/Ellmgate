import { eq, notInArray, type SQL } from "drizzle-orm"
import { db } from "#db"
import { agentPersonaTable, llmConfigTable, policyTable, tenantTable } from "#schema"
import { AppDefaultAgents } from "@vindcom/platform-core/schemas/app-default-agents"
import { getEffectiveLicenseContext } from "#lib/server/license-features.ts"
import type { LicenseTransaction } from "#lib/server/license-enforcement.ts"
import { BuiltInPersonaSeeds } from "#lib/server/built-in-persona-seeds.ts"
import {
  editionOf,
  limitOf,
  pausedIds,
  type Edition,
  type EditionLimitUsage,
  type LimitedResource,
  type RankedItem,
} from "#lib/edition-limits.ts"

export namespace EditionLimitState {
  export type Executor = LicenseTransaction | ReturnType<typeof db>

  export type PersonaRow = RankedItem & { readonly name: string }

  export type PersonaPins = {
    readonly defaultPersonaName: string | null
    readonly consoleAssistantPersonaName: string | null
    readonly defaultAgents: unknown
  }

  const NO_PINS: PersonaPins = { defaultPersonaName: null, consoleAssistantPersonaName: null, defaultAgents: null }

  export async function editionFor(tenantId: string, tx?: LicenseTransaction): Promise<Edition> {
    return editionOf(await getEffectiveLicenseContext(tenantId, tx))
  }

  export function isCustomPersona(name: string): boolean {
    return !BuiltInPersonaSeeds.isBuiltIn(name)
  }

  export function pinnedPersonaNames(pins: PersonaPins): string[] {
    const perApp = Object.values(AppDefaultAgents.stored(pins.defaultAgents))
    const names = [pins.defaultPersonaName, pins.consoleAssistantPersonaName, ...perApp]
    return [...new Set(names.flatMap((name) => (typeof name === "string" && name.trim() ? [name.trim()] : [])))]
  }

  export function pausedModels(rows: readonly RankedItem[], edition: Edition): ReadonlySet<string> {
    return pausedIds(rows, limitOf(edition, "models"))
  }

  export function pausedPersonas(
    rows: readonly PersonaRow[],
    edition: Edition,
    pins: PersonaPins,
  ): ReadonlySet<string> {
    const custom = rows.filter((row) => isCustomPersona(row.name))
    const pinnedIds = pinnedPersonaNames(pins).flatMap((name) => {
      const row = custom.find((entry) => entry.name === name)
      return row ? [row.id] : []
    })
    return pausedIds(custom, limitOf(edition, "customPersonas"), pinnedIds)
  }

  export function withoutPaused<T extends { readonly id: string }>(
    rows: readonly T[],
    paused: ReadonlySet<string>,
  ): T[] {
    return rows.filter((row) => !paused.has(row.id))
  }

  export function withEffectiveEnabled<T extends { readonly id: string; readonly enabled: boolean }>(
    rows: readonly T[],
    paused: ReadonlySet<string>,
  ): T[] {
    return rows.map((row) => (paused.has(row.id) && row.enabled ? { ...row, enabled: false } : row))
  }

  async function modelRows(executor: Executor, tenantId: string): Promise<RankedItem[]> {
    return executor
      .select({ id: llmConfigTable.id, createdAt: llmConfigTable.createdAt })
      .from(llmConfigTable)
      .where(eq(llmConfigTable.tenantId, tenantId))
  }

  async function personaRows(executor: Executor, tenantId: string): Promise<PersonaRow[]> {
    return executor
      .select({ id: agentPersonaTable.id, name: agentPersonaTable.name, createdAt: agentPersonaTable.createdAt })
      .from(agentPersonaTable)
      .where(eq(agentPersonaTable.tenantId, tenantId))
  }

  async function policyRows(executor: Executor, tenantId: string): Promise<RankedItem[]> {
    return executor
      .select({ id: policyTable.id, createdAt: policyTable.createdAt })
      .from(policyTable)
      .where(eq(policyTable.tenantId, tenantId))
  }

  export async function personaPins(tenantId: string, executor: Executor = db()): Promise<PersonaPins> {
    const [tenant] = await executor
      .select({
        defaultPersonaName: tenantTable.defaultPersonaName,
        consoleAssistantPersonaName: tenantTable.consoleAssistantPersonaName,
        defaultAgents: tenantTable.defaultAgents,
      })
      .from(tenantTable)
      .where(eq(tenantTable.id, tenantId))
      .limit(1)
    return tenant ?? NO_PINS
  }

  export async function pausedModelIds(tenantId: string): Promise<ReadonlySet<string>> {
    const edition = await editionFor(tenantId)
    if (limitOf(edition, "models") === null) return new Set()
    return pausedModels(await modelRows(db(), tenantId), edition)
  }

  export async function pausedPersonaIds(tenantId: string): Promise<ReadonlySet<string>> {
    const edition = await editionFor(tenantId)
    if (limitOf(edition, "customPersonas") === null) return new Set()
    const [rows, pins] = await Promise.all([personaRows(db(), tenantId), personaPins(tenantId)])
    return pausedPersonas(rows, edition, pins)
  }

  export async function withoutPausedModels<T extends RankedItem>(
    tenantId: string,
    allRows: readonly T[],
  ): Promise<T[]> {
    return withoutPaused(allRows, pausedModels(allRows, await editionFor(tenantId)))
  }

  export function excludingModels(paused: ReadonlySet<string>): SQL | undefined {
    return paused.size === 0 ? undefined : notInArray(llmConfigTable.id, [...paused])
  }

  export function excludingPersonas(paused: ReadonlySet<string>): SQL | undefined {
    return paused.size === 0 ? undefined : notInArray(agentPersonaTable.id, [...paused])
  }

  export async function effectiveModelRows<T extends { readonly id: string }>(
    tenantId: string,
    rows: readonly T[],
  ): Promise<T[]> {
    if (rows.length === 0) return []
    return withoutPaused(rows, await pausedModelIds(tenantId))
  }

  export async function unpausedPersonaRows<T extends { readonly id: string }>(
    tenantId: string,
    rows: readonly T[],
  ): Promise<T[]> {
    if (rows.length === 0) return []
    return withoutPaused(rows, await pausedPersonaIds(tenantId))
  }

  export async function effectivePersonaRows<T extends { readonly id: string; readonly enabled: boolean }>(
    tenantId: string,
    rows: readonly T[],
  ): Promise<T[]> {
    if (rows.length === 0) return []
    return withEffectiveEnabled(rows, await pausedPersonaIds(tenantId))
  }

  export async function countFor(executor: Executor, tenantId: string, resource: LimitedResource): Promise<number> {
    if (resource === "models") return (await modelRows(executor, tenantId)).length
    if (resource === "policies") return (await policyRows(executor, tenantId)).length
    return (await personaRows(executor, tenantId)).filter((row) => isCustomPersona(row.name)).length
  }

  async function pausedFor(tenantId: string, resource: LimitedResource): Promise<ReadonlySet<string>> {
    if (resource === "models") return pausedModelIds(tenantId)
    if (resource === "customPersonas") return pausedPersonaIds(tenantId)
    return new Set()
  }

  export async function usage(tenantId: string, resource: LimitedResource): Promise<EditionLimitUsage> {
    const edition = await editionFor(tenantId)
    const [count, paused] = await Promise.all([countFor(db(), tenantId, resource), pausedFor(tenantId, resource)])
    return { edition, resource, limit: limitOf(edition, resource), count, pausedIds: [...paused] }
  }
}
