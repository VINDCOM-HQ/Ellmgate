import { gatewayServiceTarget } from "#lib/server/gateway-auth.ts"
import { houseHeaders } from "#lib/server/request-correlation.ts"
import type { SQL } from "drizzle-orm"
import type { ObservabilityConsoleHost } from "@vindcom/platform-core/enterprise-contracts/observability-console"
import { env } from "#runtime-env"
import { summarizeAgentFleet } from "#lib/utils/agent-fleet-status.ts"
import { withAdvisoryXactLock } from "#lib/server/advisory-lock.ts"
import { parseBody, parseInput } from "#lib/server/api-utils.ts"
import { SYSTEM_AUDIT_ACTOR_ID } from "#lib/server/audit-constants.ts"
import { ConsoleChangeFields } from "#lib/server/console-change-fields.ts"
import { queryAuditGapSummary } from "#lib/server/audit-gap-query.ts"
import { loadEnterpriseScanners } from "#lib/server/enterprise-loader.ts"
import { INTEGRATION_AGENT_TYPE } from "#lib/server/integration-service-user.ts"
import { GATEWAY_NON_ERROR_OUTCOMES, recordMetricSample } from "#lib/server/metric-collector.ts"
import { queryDailyMetricTimeSeries, shouldUseDailyRollup } from "#lib/server/metric-rollup.ts"
import {
  listUserIdsInDepartments,
  presentAuditRows,
  projectAuditDetailsForMetadata,
  usageDepartmentCondition,
} from "#lib/server/observability-access.ts"
import { isAlertsObservabilityLicensed } from "#lib/server/observability-license.ts"
import { loadRetentionPolicy, policyFromRow } from "#lib/server/observability-retention-policy.ts"
import { logger } from "#lib/server/server-logger.ts"
import { decodePageCursor, keysetPage, paginate } from "#lib/server/paginate.ts"
import { withTelemetrySystemDb } from "#lib/server/telemetry-system-db.ts"
import { TOKEN_USAGE_SOURCES, isAdminConsoleChatSessionId } from "#lib/server/token-usage-source.ts"
import { MICRO_CENTS_PER_USD } from "#lib/server/usage-cost.ts"
import { createdOnce } from "#lib/server/created-once.ts"

async function loadContentRedactor(): Promise<(content: string) => string> {
  const { SecretsDetector, PciDetector, PiiDetector } = await loadEnterpriseScanners()
  return (content) => PiiDetector.redact(PciDetector.redact(SecretsDetector.redact(content)))
}

export function createObservabilityHost(): ObservabilityConsoleHost<SQL> {
  return {
    logger: {
      error: (message, meta) => logger.error(message, meta),
      warn: (message, meta) => logger.warn(message, meta),
      info: (message, meta) => logger.info(message, meta),
    },
    auditDiff: (before, after, keys) => ConsoleChangeFields.diff(before, after, keys),
    parseBody,
    parseInput,
    usageDepartmentCondition: (allowedDepartmentIds) => usageDepartmentCondition(allowedDepartmentIds),
    listUserIdsInDepartments,
    projectAuditDetailsForMetadata,
    presentAuditRows,
    integrationAgentType: INTEGRATION_AGENT_TYPE,
    tokenUsageSources: {
      webui: TOKEN_USAGE_SOURCES.WEBUI,
      consoleAssistant: TOKEN_USAGE_SOURCES.CONSOLE_ASSISTANT,
    },
    isAdminConsoleChatSessionId,
    loadContentRedactor,
    systemAuditActorId: SYSTEM_AUDIT_ACTOR_ID,
    recordMetricSample: (sample) => recordMetricSample(sample),
    queryAuditGapSummary: (tenantId, options) => queryAuditGapSummary(tenantId, options),
    microCentsPerUsd: MICRO_CENTS_PER_USD,
    gatewayNonErrorOutcomes: GATEWAY_NON_ERROR_OUTCOMES,
    countStaleAgents: (agents) => summarizeAgentFleet(agents).stale,
    shouldUseDailyRollup,
    queryDailyMetricTimeSeries,
    withTelemetrySystemDb,
    encryptionKey: () => env().ENCRYPTION_KEY,
    gatewayServiceTarget,
    houseHeaders,
    withAdvisoryLock: withAdvisoryXactLock,
    alertsLicensed: isAlertsObservabilityLicensed,
    loadRetentionPolicy,
    retentionPolicyFromRow: policyFromRow,
    paginate,
    createdOnce,
    keysetPage,
    decodePageCursor,
  }
}
