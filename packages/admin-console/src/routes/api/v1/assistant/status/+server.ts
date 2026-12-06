import type { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
import { requireAuth } from "#lib/server/auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { getMergedPermissionFlags } from "#lib/server/department-auth.ts"
import {
  getConsoleAssistantPersonaName,
  resolveConsoleAssistant,
  resolveMatchedRoleIds,
} from "#lib/server/assistant-persona.ts"
import { listConsoleAssistantModels } from "#lib/server/assistant-models.ts"
import { loadAssistantContextPolicy } from "#lib/server/assistant-memory-config.ts"
import { compactionThresholdRatio } from "#lib/server/assistant-compaction.ts"
import { NO_STORE } from "#lib/server/assistant-route.ts"
import { consoleAssistantGatewayReady } from "#lib/server/console-gateway-assertion.ts"
import { getEffectiveLicenseContext, hasLicenseFeature } from "#lib/server/license-features.ts"
import type { RequestHandler } from "./$types"

function statusResponse(data: AssistantApi.Status): Response {
  return Response.json({ data }, { headers: NO_STORE })
}

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAuth(request)
    const license = await getEffectiveLicenseContext(auth.tenantId)
    if (!hasLicenseFeature(license, "consoleAssistant")) {
      return statusResponse({
        ready: false,
        licensed: false,
        reason: "license_required",
        personaName: null,
      })
    }

    const personaName = await getConsoleAssistantPersonaName(auth.tenantId)
    if (!personaName) {
      return statusResponse({
        ready: false,
        licensed: true,
        reason: "not_configured",
        personaName: null,
      })
    }

    if (!(await consoleAssistantGatewayReady(auth.tenantId))) {
      return statusResponse({
        ready: false,
        licensed: true,
        reason: "misconfigured",
        personaName,
      })
    }

    const matchedRoleIds = await resolveMatchedRoleIds(auth)
    const permissionFlags = await getMergedPermissionFlags(auth)
    const bypassUserAccessChecks = permissionFlags.manage_platform === true
    const resolution = await resolveConsoleAssistant(auth, matchedRoleIds, undefined, { bypassUserAccessChecks })
    if (!resolution.ready) {
      return statusResponse({
        ready: false,
        licensed: true,
        reason: resolution.reason,
        personaName,
      })
    }

    const modelCatalog = await listConsoleAssistantModels(auth.tenantId, personaName, matchedRoleIds, {
      bypassUserAccessChecks,
    })
    const contextPolicy = await loadAssistantContextPolicy(auth.tenantId)
    return statusResponse({
      ready: true,
      licensed: true,
      personaName: resolution.personaName,
      providerId: resolution.providerId,
      modelId: resolution.modelId,
      modelStrategy: modelCatalog.modelStrategy,
      models: modelCatalog.models,
      compaction: {
        autoEnabled: contextPolicy.autoCompaction,
        threshold: compactionThresholdRatio(contextPolicy.compactionThresholdPercent),
      },
    })
  } catch (e) {
    return handleError(e)
  }
}
