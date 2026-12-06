import { llmConfigTable } from "#schema"
import { TokenLimit } from "@vindcom/platform-core/schemas/token-limit"
import { buildLimitSubject, evaluateTokenLimits } from "#lib/server/token-limit-evaluator.ts"
import { catalogueRatesFrom, resolveRatesFromCatalogue, type PricingRates } from "#lib/server/usage-pricing.ts"
import type { ModelsDevData } from "#lib/server/models-dev.ts"
import { ConfigTransform } from "@vindcom/platform-core/config/config-transform"
import type { Policy } from "@vindcom/platform-core/schemas/policy"
import type { tokenLimitTable } from "#schema"

interface StoredPolicyRule {
  permission?: unknown
  pattern?: unknown
  action?: unknown
  intent?: unknown
  pathPattern?: unknown
  recursive?: unknown
  force?: unknown
  urlPattern?: unknown
  envPattern?: unknown
}

export function flattenPolicyRules(policies: readonly { rules: unknown }[]): Policy.Rule[] {
  const out: Policy.Rule[] = []
  for (const policy of policies) {
    const rules = Array.isArray(policy.rules) ? (policy.rules as StoredPolicyRule[]) : []
    for (const rule of rules) {
      if (typeof rule.permission !== "string" || typeof rule.action !== "string") continue
      const action = rule.action as Policy.Rule["action"]
      if (typeof rule.intent === "string") {
        out.push({
          permission: rule.permission,
          pattern: typeof rule.pattern === "string" ? rule.pattern : "*",
          intent: rule.intent as Policy.IntentKind,
          pathPattern: typeof rule.pathPattern === "string" ? rule.pathPattern : undefined,
          recursive: typeof rule.recursive === "boolean" ? rule.recursive : undefined,
          force: typeof rule.force === "boolean" ? rule.force : undefined,
          urlPattern: typeof rule.urlPattern === "string" ? rule.urlPattern : undefined,
          envPattern: typeof rule.envPattern === "string" ? rule.envPattern : undefined,
          action,
        })
        continue
      }
      out.push({
        permission: rule.permission,
        pattern: typeof rule.pattern === "string" ? rule.pattern : "*",
        action,
      })
    }
  }
  return out
}

export function computePeriodBounds(
  period: "daily" | "monthly",
  now: Date,
): { periodStart: string; periodEnd?: string } {
  return TokenLimit.periodBounds(period, now)
}

export async function buildUsageLimits(
  limitRows: (typeof tokenLimitTable.$inferSelect)[],
  matchedRoleIds: string[],
  tenantId: string,
  userId: string,
  now: Date,
): Promise<TokenLimit.Managed[]> {
  const subject = await buildLimitSubject(tenantId, userId, matchedRoleIds, now)
  const evaluation = await evaluateTokenLimits(subject, now, { rows: limitRows })
  return evaluation.usageLimits
}

export function buildModelPricing(
  enabledModels: (typeof llmConfigTable.$inferSelect)[],
  modelsDevData?: ModelsDevData,
): Record<string, PricingRates> {
  return Object.fromEntries(
    enabledModels.flatMap((m) => {
      const catalogue = catalogueRatesFrom(modelsDevData ?? null, m.providerId, m.modelId)
      const { rates } = resolveRatesFromCatalogue(m.pricing, catalogue)
      if (!rates) return []
      return [[`${ConfigTransform.normalizeProviderId(m.providerId)}/${m.modelId}`, rates] as const]
    }),
  )
}

export function formatMicroCents(microCents: number): string {
  return `$${(microCents / 100_000_000).toFixed(2)}`
}
