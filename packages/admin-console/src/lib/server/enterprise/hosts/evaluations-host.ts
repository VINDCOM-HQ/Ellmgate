import type { EvaluationsConsoleHost } from "@vindcom/platform-core/enterprise-contracts/evaluations"
import { isTableMissing, parseBody, parseInput } from "#lib/server/api-utils.ts"
import { readLockAcquired } from "#lib/server/advisory-lock.ts"
import { csvCell, csvNumberCell } from "#lib/server/csv-cell.ts"
import { getEffectiveLicenseContext, hasLicenseFeature } from "#lib/server/license-features.ts"
import { paginate } from "#lib/server/paginate.ts"
import { logger } from "#lib/server/server-logger.ts"
import { resolveUsageCostMicroCents } from "#lib/server/usage-pricing.ts"
import { createdOnce } from "#lib/server/created-once.ts"
import { internalEnterpriseData } from "#lib/server/internal-reply.ts"
import { EngineBuiltInAgents } from "#lib/server/engine-built-in-agents.ts"

export function createEvaluationsHost(): EvaluationsConsoleHost {
  return {
    logger: {
      error: (message, meta) => logger.error(message, meta),
      warn: (message, meta) => logger.warn(message, meta),
      info: (message, meta) => logger.info(message, meta),
    },
    parseBody,
    parseInput,
    paginate,
    createdOnce,
    isTableMissing,
    csvCell,
    csvNumberCell,
    readLockAcquired,
    evaluationsLicensed: async (tenantId) =>
      hasLicenseFeature(await getEffectiveLicenseContext(tenantId), "evaluations"),
    isEngineBuiltInAgent: EngineBuiltInAgents.isEngineBuiltIn,
    resolveUsageCostMicroCents,
    internalData: internalEnterpriseData,
  }
}
