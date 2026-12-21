import { apiErrorResponse, handleError } from "#lib/server/api-utils.ts"
import { configHeadResponse, notModified } from "#lib/server/config-conditional.ts"
import { ifNoneMatchHolds } from "#lib/server/conditional-request.ts"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { signAgentConfigResponse } from "#lib/server/config-signing-keys.ts"
import { requireDeviceCaller } from "#lib/server/device-caller.ts"
import { resolveConfigCaller } from "#lib/server/agent-config/config-caller.ts"
import { agentHostnameParam, buildManagedConfig } from "#lib/server/agent-config/managed-config-builder.ts"
import { ConsoleContract } from "@vindcom/platform-core/device-api/console-contract"
import { noteConfigContract, signalContext } from "#lib/server/client-compatibility-signals.ts"
import type { RequestHandler } from "./$types"

export const HEAD: RequestHandler = async ({ request, url }) => {
  try {
    const caller = await requireDeviceCaller(request, "config")
    if (caller.kind === "respond") return caller.response
    const resolved = await resolveConfigCaller(caller.auth, caller.enrollment, agentHostnameParam(url))
    if (!resolved) return apiErrorResponse({ status: 404, code: "tenant_not_found", message: "Tenant not found" })
    return configHeadResponse(request, resolved.etag)
  } catch (e) {
    return handleError(e)
  }
}

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const caller = await requireDeviceCaller(request, "config")
    if (caller.kind === "respond") return caller.response
    const { auth, enrollment } = caller
    const hostname = agentHostnameParam(url)
    const resolved = await resolveConfigCaller(auth, enrollment, hostname)
    if (!resolved) return apiErrorResponse({ status: 404, code: "tenant_not_found", message: "Tenant not found" })
    await noteConfigContract(request, signalContext(request, auth.tenantId, resolved.user?.id ?? null), hostname)
    if (ifNoneMatchHolds(request, resolved.etag)) return notModified(resolved.etag)

    const { tenant, user, matchedRoles, licenseCtx, agentsMd, auditRecording, elevatedExecution, departmentIds } =
      resolved
    const config = await buildManagedConfig({
      tenant,
      user,
      idpUserId: user?.idpUserId ?? auth.userId,
      matchedRoles,
      licenseCtx,
      hostname,
      agentsMd,
      seedDefaults: false,
      auditRecording,
      elevatedExecution,
      departmentIds,
    })

    const rawBody = JSON.stringify(config.body)
    return new Response(rawBody, {
      headers: {
        ...enrollment.responseHeaders,
        ...ConsoleContract.header(),
        ETag: config.etag,
        "Content-Type": "application/json",
        [ConfigSignature.SIGNATURE_HEADER]: await signAgentConfigResponse({
          tenantId: tenant.id,
          userId: user?.id ?? auth.userId,
          typ: "config",
          version: config.body.version,
          rawBody,
          request,
        }),
      },
    })
  } catch (e) {
    return handleError(e)
  }
}
