import { eq } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { tenantTable } from "#schema"
import { AgentPersona } from "@vindcom/platform-core/schemas/agent-persona"
import { ImprovementTargeting } from "@vindcom/platform-core/schemas/improvement-targeting"
import { ConfigPublisher } from "../../config-publisher"
import { BuiltInAvailability } from "../../built-in-availability"
import { ImprovementTargetingStore } from "../../improvement-targeting-store"
import { PersonaAvailabilityStore } from "../../persona-availability-store"
import { ConsoleRestore } from "../target"
import { revalidated } from "../restore-values"

const MANAGE_AI = "manage_ai"

const AVAILABILITY_FIELDS = ["apps", "userIds", "roleIds", "departmentIds"] as const

const IMPROVEMENT_FIELDS = ["policy", "audience"] as const

async function recordedAvailability(tenantId: string, name: string): Promise<PersonaAvailabilityStore.Recorded> {
  return PersonaAvailabilityStore.recorded((await PersonaAvailabilityStore.byName(tenantId)).get(name))
}

async function restorableBuiltIn(tenantId: string, resourceKey: string): Promise<string> {
  const name = BuiltInAvailability.builtInName(ConsoleRestore.key(resourceKey))
  if (!name) throw ConsoleRestore.invalid("No built-in agent has this name")
  if (await BuiltInAvailability.keptCopyUses(tenantId, name)) throw ConsoleRestore.invalid(BuiltInAvailability.KEPT_COPY_MESSAGE)
  return name
}

const builtInAvailability: ConsoleRestore.Target = {
  resource: "persona-availability",
  authorize: ConsoleRestore.permission(MANAGE_AI),
  fields: AVAILABILITY_FIELDS,
  secretFields: [],
  recreate: true,
  current: async (tenantId, resourceKey) => {
    const name = BuiltInAvailability.builtInName(resourceKey)
    return name ? recordedAvailability(tenantId, name) : null
  },
  apply: async ({ actor, resourceKey, values }) => {
    const name = await restorableBuiltIn(actor.tenantId, resourceKey)
    const recordedValues = ConsoleRestore.pickDefined(values, AVAILABILITY_FIELDS)
    const availability = ConsoleRestore.parse(
      AgentPersona.Availability.nullable(),
      PersonaAvailabilityStore.fromRecorded(recordedValues),
    )
    await revalidated(() => PersonaAvailabilityStore.assertInTenant(actor.tenantId, availability))
    const before = await recordedAvailability(actor.tenantId, name)
    const stored = await withTenantDbTransaction(actor.tenantId, (tx) =>
      PersonaAvailabilityStore.write(tx, actor.tenantId, name, availability),
    )
    return { before, after: PersonaAvailabilityStore.recorded(stored), details: { personaName: name } }
  },
  publish: async (tenantId) => {
    await ConfigPublisher.publishConfigChanged(tenantId, "personas")
  },
}

const improvementTargeting: ConsoleRestore.Target = {
  resource: "improvement-policy",
  authorize: ConsoleRestore.permission(MANAGE_AI),
  fields: IMPROVEMENT_FIELDS,
  secretFields: [],
  recreate: true,
  current: async (tenantId, resourceKey) =>
    resourceKey === tenantId ? ImprovementTargetingStore.recorded(await ImprovementTargetingStore.read(tenantId)) : null,
  apply: async ({ actor, resourceKey, values }) => {
    if (ConsoleRestore.key(resourceKey) !== actor.tenantId) {
      throw ConsoleRestore.invalid("This version belongs to another organisation")
    }
    const stored = ConsoleRestore.parse(
      ImprovementTargeting.Stored.nullable(),
      ImprovementTargetingStore.fromRecorded(ConsoleRestore.pickDefined(values, IMPROVEMENT_FIELDS)),
    )
    await revalidated(() => ImprovementTargetingStore.assertValid(actor.tenantId, stored))
    await ConsoleRestore.lockRows(tenantTable, eq(tenantTable.id, actor.tenantId))
    const before = ImprovementTargetingStore.recorded(await ImprovementTargetingStore.read(actor.tenantId))
    const after = await ImprovementTargetingStore.write(actor.tenantId, stored)
    return { before, after: ImprovementTargetingStore.recorded(after) }
  },
  publish: async (tenantId) => {
    await ConfigPublisher.publishConfigChanged(tenantId, "tenant")
  },
}

export const personaTargetingRestoreTargets: readonly ConsoleRestore.Target[] = [
  builtInAvailability,
  improvementTargeting,
]
