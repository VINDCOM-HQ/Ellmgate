import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { llmConfigTable } from "#schema"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import {
  parseGroupsHeader,
  parseActingRoleIdsHeader,
  parsePrincipalHeader,
  resolveEffectiveRoleIds,
  withActingPersonRoles,
} from "#lib/server/gateway-roles.ts"
import { allowedByEverySet } from "#lib/server/caller-role-sets.ts"
import { internalData, internalQuery } from "#lib/server/internal-reply.ts"
import { findModelInfo, getModelsDevData } from "#lib/server/models-dev.ts"
import {
  effectiveInputModalities,
  modelReasoning,
  withInputModalities,
  withReasoning,
} from "#lib/server/model-input-modalities.ts"
import { servedModelOptions, withModelOptions } from "#lib/server/gateway-model-options.ts"
import { getEffectiveLicenseContext, hasLicenseFeature } from "#lib/server/license-features.ts"
import { logger } from "#lib/server/server-logger.ts"
import { EditionLimitState } from "#lib/server/edition-limit-state.ts"
import { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, params, url }) => {
  try {
    requireGatewayService(request)

    const tenantId = await gatewayDeploymentTenantId()

    const groups = parseGroupsHeader(request.headers.get("x-user-groups"))
    const actingRoleIds = parseActingRoleIdsHeader(request.headers.get("x-ellmgate-acting-role-ids"))
    const principalId = parsePrincipalHeader(params.userId)
    const effectiveRoleIds = await resolveEffectiveRoleIds(tenantId, groups, actingRoleIds, principalId)
    const roleSets = await withActingPersonRoles(tenantId, effectiveRoleIds, actingRoleIds, principalId)

    const { allowedModelIds } = internalQuery("gateway.users.models", GatewayCatalogueApi.UserModelsQuery, url)
    const integrationAllowed = new Set(allowedModelIds ? allowedModelIds.split(",") : [])

    const [rows, paused] = await Promise.all([
      db()
        .select({
          id: llmConfigTable.id,
          providerId: llmConfigTable.providerId,
          modelId: llmConfigTable.modelId,
          allowedRoleIds: llmConfigTable.allowedRoleIds,
          modelOptions: llmConfigTable.modelOptions,
        })
        .from(llmConfigTable)
        .where(and(eq(llmConfigTable.tenantId, tenantId), eq(llmConfigTable.enabled, true))),
      EditionLimitState.pausedModelIds(tenantId),
    ])

    const visible = EditionLimitState.withoutPaused(rows, paused).filter((r) =>
      allowedByEverySet(r.allowedRoleIds, roleSets),
    )

    const scoped =
      integrationAllowed.size === 0
        ? visible
        : visible.filter((r) => integrationAllowed.has(`${r.providerId}:${r.modelId}`))

    const customModels = hasLicenseFeature(await getEffectiveLicenseContext(tenantId), "customModels")
    const catalogue = await getModelsDevData()
    const served = scoped.flatMap((r) => {
      const options = servedModelOptions(r.modelOptions, customModels)
      if (!options.readable) {
        logger.warn("model options unreadable: model withheld from the gateway", {
          providerId: r.providerId,
          modelId: r.modelId,
        })
        return []
      }
      const entry = withReasoning(
        withInputModalities(
          { providerId: r.providerId, modelId: r.modelId },
          effectiveInputModalities(r.modelOptions, findModelInfo(catalogue, r.providerId, r.modelId)),
        ),
        modelReasoning(r.modelOptions),
      )
      return [withModelOptions(entry, options.options)]
    })
    return internalData("gateway.users.models", served)
  } catch (e) {
    return handleError(e)
  }
}
