import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { ApiError } from "#lib/server/api-utils.ts"
import { isEnterpriseEditionRequired } from "#lib/server/enterprise-loader.ts"
import { rethrowAsEnterprisePageError } from "#lib/server/enterprise-page-refusal.ts"
import { GatewayRequestLogLicenceRequired, requireGatewayRequestLog } from "#lib/server/gateway-request-log-access.ts"
import { logger } from "#lib/server/server-logger.ts"
import {
  GATEWAY_OPS_USAGE_PERMISSIONS,
  loadGatewayOpsRequestLogAggregate,
} from "#lib/server/gateway-ops-request-log-aggregate.ts"
import {
  GATEWAY_OPS_FILTERS_DEFERRED,
  GATEWAY_OPS_FILTERS_IMPLEMENTED,
  buildGatewayOpsClearFiltersHref,
  buildGatewayOpsFilterOptions,
  buildGatewayOpsRemoveFilterHref,
  buildGatewayOpsSoftResponse,
  gatewayOpsHasActiveFilters,
  hardenGatewayOpsPageAggregate,
  parseGatewayOpsAppliedFilters,
  type GatewayOpsPageAggregate,
} from "#lib/utils/gateway-ops-display.ts"
import type { PageServerLoad } from "./$types"

const GATEWAY_OPS_FEATURE_LABEL = "Gateway Ops"

function isLicenceRefusal(error: unknown): boolean {
  return isEnterpriseEditionRequired(error) || error instanceof GatewayRequestLogLicenceRequired
}

const pageMeta = {
  pageRoute: "/gateway-ops" as const,
  readOnly: true as const,
  filtersImplemented: GATEWAY_OPS_FILTERS_IMPLEMENTED,
  filtersDeferred: GATEWAY_OPS_FILTERS_DEFERRED,
  clearFiltersHref: buildGatewayOpsClearFiltersHref(),
}

function withFilterMeta(url: URL, aggregate: GatewayOpsPageAggregate) {
  const appliedFilters = parseGatewayOpsAppliedFilters(url).map((filter) => ({
    ...filter,
    removeHref: buildGatewayOpsRemoveFilterHref(url, filter.key),
  }))
  return {
    ...pageMeta,
    appliedFilters,
    filterOptions: buildGatewayOpsFilterOptions(aggregate.summary),
    hasActiveFilters: gatewayOpsHasActiveFilters(url),
    aggregate,
  }
}

function softLoad(status: "denied_or_invalid_scope" | "failed_soft", reasonCode: string, url?: URL) {
  const aggregate = buildGatewayOpsSoftResponse(status, reasonCode)
  if (!url) {
    return {
      ...pageMeta,
      appliedFilters: [] as Array<ReturnType<typeof parseGatewayOpsAppliedFilters>[number] & { removeHref: string }>,
      filterOptions: buildGatewayOpsFilterOptions(undefined),
      hasActiveFilters: false,
      aggregate,
    }
  }
  return withFilterMeta(url, aggregate)
}

export const load: PageServerLoad = async ({ request, url }) => {
  try {
    const auth = await requireAnyPermission(request, [...GATEWAY_OPS_USAGE_PERMISSIONS])
    await requireGatewayRequestLog(auth.tenantId)
    const aggregate = await loadGatewayOpsRequestLogAggregate({ tenantId: auth.tenantId }, url)
    const pageAggregate: GatewayOpsPageAggregate = hardenGatewayOpsPageAggregate({
      ...aggregate,
      dashboardUiImplemented: true,
    })
    return withFilterMeta(url, pageAggregate)
  } catch (error) {
    if (isLicenceRefusal(error)) rethrowAsEnterprisePageError(error, GATEWAY_OPS_FEATURE_LABEL)
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
      return softLoad("denied_or_invalid_scope", "permission_denied")
    }
    if (error instanceof ApiError && error.status === 400) {
      return softLoad("denied_or_invalid_scope", "invalid_query", url)
    }
    logger.error("gateway ops page load failed", { error: error instanceof Error ? error.message : String(error) })
    return softLoad("failed_soft", "page_load_failed", url)
  }
}
