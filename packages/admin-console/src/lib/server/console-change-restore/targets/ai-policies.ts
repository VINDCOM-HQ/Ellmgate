import { eq } from "drizzle-orm"
import { LanguagePolicy } from "@vindcom/platform-core/schemas/language-policy"
import { MemoryPolicy } from "@vindcom/platform-core/schemas/memory-policy"
import { languagePolicyTable, memoryPolicyTable } from "#schema"
import { ConfigPublisher } from "../../config-publisher"
import { loadLanguagePolicy, saveLanguagePolicy } from "../../language-policy"
import { loadMemoryPolicy, saveMemoryPolicy } from "../../memory-policy-store"
import { ConsoleRestore } from "../target"

const LANGUAGE_FIELDS = [
  "language",
  "spelling",
  "formality",
  "forbiddenCharacters",
  "forbiddenPhrases",
  "styleGuide",
  "enabled",
] as const

const MEMORY_FIELDS = ["enabled", "retentionDays", "maxFactsPerWorkspace", "disallowedHalls", "digestTokens"] as const

const languagePolicy: ConsoleRestore.Target = {
  resource: "language-policy",
  authorize: ConsoleRestore.permission("manage_ai"),
  fields: LANGUAGE_FIELDS,
  secretFields: [],
  recreate: false,
  current: async (tenantId) => {
    await ConsoleRestore.lockRows(languagePolicyTable, eq(languagePolicyTable.tenantId, tenantId))
    return (await loadLanguagePolicy(tenantId)).policy
  },
  apply: async ({ actor, values }) => {
    const change = await saveLanguagePolicy(actor.tenantId, ConsoleRestore.parse(LanguagePolicy.Update, values))
    return { before: change.before, after: change.after.policy }
  },
  publish: async (tenantId) => {
    await ConfigPublisher.publishConfigChanged(tenantId, "language-policy")
  },
}

const memoryPolicy: ConsoleRestore.Target = {
  resource: "memory-policy",
  authorize: ConsoleRestore.permission("manage_ai"),
  fields: MEMORY_FIELDS,
  secretFields: [],
  recreate: false,
  current: async (tenantId) => {
    await ConsoleRestore.lockRows(memoryPolicyTable, eq(memoryPolicyTable.tenantId, tenantId))
    return (await loadMemoryPolicy(tenantId)).policy
  },
  apply: async ({ actor, values }) => {
    const change = await saveMemoryPolicy(actor.tenantId, ConsoleRestore.parse(MemoryPolicy.Update, values))
    return { before: change.before, after: change.after.policy }
  },
  publish: async (tenantId) => {
    await ConfigPublisher.publishConfigChanged(tenantId, "memory-policy")
  },
}

export const aiPolicyRestoreTargets: readonly ConsoleRestore.Target[] = [languagePolicy, memoryPolicy]
