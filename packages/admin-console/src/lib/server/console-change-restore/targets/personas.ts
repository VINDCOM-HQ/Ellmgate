import { and, eq } from "drizzle-orm"
import { db, withTenantDbTransaction } from "#db"
import { agentPersonaTable } from "#schema"
import { ConfigPublisher } from "../../config-publisher"
import { clearConsoleAssistantPersonaIfMatches } from "../../assistant-persona"
import { BuiltInPersonaSeeds } from "../../built-in-persona-seeds"
import { EngineBuiltInAgents } from "../../engine-built-in-agents"
import { PersonaAvailabilityStore } from "../../persona-availability-store"
import { HarnessVersion } from "../../harness-version"
import { ImprovementTargetingStore } from "../../improvement-targeting-store"
import { PersonaDefaultGuard } from "../../persona-default-guard"
import { PersonaInput } from "../../persona-input"
import { ConsoleRestore } from "../target"
import { nullsOf, revalidated, withoutNulls } from "../restore-values"

const MANAGE_AI = "manage_ai"

const PERSONA_FIELDS = [
  "name",
  "description",
  "specialty",
  "mode",
  "prompt",
  "color",
  "hidden",
  "modelStrategy",
  "model",
  "routingRules",
  "permission",
  "harness",
  "availability",
  "enabled",
] as const

const PERSONA_NULLABLE = ["description", "specialty", "color"] as const

async function lockedPersona(tenantId: string, id: string) {
  const [row] = await db()
    .select()
    .from(agentPersonaTable)
    .where(and(eq(agentPersonaTable.tenantId, tenantId), eq(agentPersonaTable.id, id)))
    .for("update")
  return row ?? null
}

type PersonaRow = NonNullable<Awaited<ReturnType<typeof lockedPersona>>>

async function withAvailability(tenantId: string, row: PersonaRow) {
  return { ...row, availability: (await PersonaAvailabilityStore.byName(tenantId)).get(row.name) }
}

async function assertPersonaName(tenantId: string, existing: PersonaRow, name: string | undefined): Promise<void> {
  if (name === undefined || name === existing.name) return
  if (BuiltInPersonaSeeds.isBuiltIn(existing.name)) throw ConsoleRestore.invalid("Built-in agents cannot be renamed.")
  if (EngineBuiltInAgents.isReservedName(name)) throw ConsoleRestore.invalid("This name belongs to a built-in agent.")
  const [duplicate] = await db()
    .select({ id: agentPersonaTable.id })
    .from(agentPersonaTable)
    .where(and(eq(agentPersonaTable.tenantId, tenantId), eq(agentPersonaTable.name, name)))
    .limit(1)
  if (duplicate) throw ConsoleRestore.invalid("A persona with this name already exists")
}

function assertPersonaStrategy(existing: PersonaRow, update: PersonaInput.Update): void {
  const strategy = update.modelStrategy ?? existing.modelStrategy
  const model = update.model !== undefined ? update.model : existing.model
  if (strategy === "fixed" && !model) throw ConsoleRestore.invalid("Model is required when model strategy is 'fixed'")
  const rules = update.routingRules ?? existing.routingRules
  if (strategy === "routed" && rules.length === 0) {
    throw ConsoleRestore.invalid("At least one routing rule is required when model strategy is 'routed'")
  }
}

function assertPersonaHarness(existing: PersonaRow, update: PersonaInput.Update): void {
  const name = update.name ?? existing.name
  if (update.harness && EngineBuiltInAgents.isEngineBuiltIn(name)) {
    throw ConsoleRestore.invalid("Built-in agents keep the harness that ships with the engine.")
  }
}

function guardedPersonaFields(update: PersonaInput.Update): PersonaDefaultGuard.Fields {
  return {
    ...(update.name !== undefined ? { name: update.name } : {}),
    ...(update.mode !== undefined ? { mode: update.mode } : {}),
    ...(update.enabled !== undefined ? { enabled: update.enabled } : {}),
    ...(update.hidden !== undefined ? { hidden: update.hidden } : {}),
  }
}

async function writePersona(tenantId: string, id: string, existing: PersonaRow, update: PersonaInput.Update, nulls: Record<string, null>) {
  const { availability, harness, ...rest } = update
  const fields = harness === undefined ? rest : { ...rest, harness: HarnessVersion.settle(existing.harness, harness) }
  return withTenantDbTransaction(tenantId, async (tx) => {
    const [row] = await tx
      .update(agentPersonaTable)
      .set({ ...fields, ...nulls, ...EngineBuiltInAgents.keptAsCustom(existing, update.name) })
      .where(and(eq(agentPersonaTable.tenantId, tenantId), eq(agentPersonaTable.id, id)))
      .returning()
    if (!row) return null
    if (row.name !== existing.name) {
      await PersonaAvailabilityStore.rename(tx, tenantId, existing.name, row.name)
      await ImprovementTargetingStore.renameAgent(tx, tenantId, existing.name, row.name)
    }
    if (availability !== undefined) await PersonaAvailabilityStore.write(tx, tenantId, row.name, availability)
    return row
  })
}

const persona: ConsoleRestore.Target = {
  resource: "personas",
  authorize: ConsoleRestore.permission(MANAGE_AI),
  fields: PERSONA_FIELDS,
  secretFields: [],
  recreate: false,
  current: async (tenantId, resourceKey) => {
    const row = await lockedPersona(tenantId, ConsoleRestore.key(resourceKey))
    return row ? withAvailability(tenantId, row) : null
  },
  apply: async ({ actor, resourceKey, values }) => {
    const id = ConsoleRestore.key(resourceKey)
    const existing = await lockedPersona(actor.tenantId, id)
    if (!existing) throw ConsoleRestore.invalid("The persona no longer exists")
    const update = ConsoleRestore.parse(PersonaInput.Update, withoutNulls(values, PERSONA_NULLABLE))
    await assertPersonaName(actor.tenantId, existing, update.name)
    assertPersonaStrategy(existing, update)
    assertPersonaHarness(existing, update)
    await revalidated(() => PersonaAvailabilityStore.assertInTenant(actor.tenantId, update.availability))
    await revalidated(() =>
      PersonaDefaultGuard.assertAllowed(actor.tenantId, { kind: "update", id, fields: guardedPersonaFields(update) }),
    )
    const before = await withAvailability(actor.tenantId, existing)
    const updated = await revalidated(() =>
      writePersona(actor.tenantId, id, existing, update, nullsOf(values, PERSONA_NULLABLE)),
    )
    if (!updated) throw ConsoleRestore.staleWrite()
    if (update.enabled === false) await clearConsoleAssistantPersonaIfMatches(actor.tenantId, existing.name)
    return { before, after: await withAvailability(actor.tenantId, updated) }
  },
  publish: async (tenantId) => {
    await ConfigPublisher.publishConfigChanged(tenantId, "personas")
  },
}

export const personaRestoreTargets: readonly ConsoleRestore.Target[] = [persona]
