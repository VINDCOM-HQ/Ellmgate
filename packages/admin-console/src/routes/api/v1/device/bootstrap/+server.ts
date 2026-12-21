import { nowMs } from "@vindcom/admin-console-core/clock"
import { eq } from "drizzle-orm"
import { db } from "#db"
import { tenantTable, roleTable } from "#schema"
import { findBootstrapCaller, provisionBootstrapCaller } from "#lib/server/agent-config/bootstrap-caller.ts"
import { bearerOf, guestFromToken, recordInteractiveSignIn } from "#lib/server/interactive-sign-in.ts"
import { handleError, apiErrorResponse, parseBody, computeETag } from "#lib/server/api-utils.ts"
import { DeviceBootstrap } from "@vindcom/platform-core/device-api/bootstrap"
import { logger } from "#lib/server/server-logger.ts"
import { matchRolesForTenantSubject } from "#lib/server/subject-role-resolution.ts"
import { roleSubjectOf } from "#lib/server/role-subject.ts"
import { getEffectiveLicenseContext } from "#lib/server/license-features.ts"
import { AgentSessionAssurance } from "#lib/server/agent-session-assurance.ts"
import { resolveEffectiveAgentsMd } from "#lib/server/agents-md/resolve.ts"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import type { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"
import { loadActivePublicKey, signAgentConfigResponse } from "#lib/server/config-signing-keys.ts"
import { requireDeviceCaller } from "#lib/server/device-caller.ts"
import { callerDepartmentIds } from "#lib/server/agent-config/caller-departments.ts"
import { agentHostnameParam, buildManagedConfig } from "#lib/server/agent-config/managed-config-builder.ts"
import { resolveDeviceAuditRecording } from "#lib/server/agent-config/managed-config-audit-recording.ts"
import { resolveElevatedExecution } from "#lib/server/elevated-execution/resolve.ts"
import { bootstrapAudienceOfRequest, type BootstrapAudience } from "#lib/server/agent-config/bootstrap-audience.ts"
import { IdentityProviderStore } from "#lib/server/identity-provider-store.ts"
import { IdentityProviderIssuer } from "#lib/server/identity-provider-issuer.ts"
import { env } from "#runtime-env"
import { WebuiBootstrap } from "@vindcom/platform-core/config/managed-config-webui"
import { loadWebuiLogging } from "#lib/server/logging-settings.ts"
import { SessionTimeoutPolicy } from "#lib/session-timeout-policy.ts"
import type { RequestHandler } from "./$types"
import { CONSOLE_SUBJECT_SPACE } from "#lib/server/subject-space.ts"

async function readBootstrapRequest(request: Request): Promise<DeviceBootstrap.Request> {
  const contentType = request.headers.get("content-type") ?? ""
  return contentType.toLowerCase().includes("application/json") ? parseBody(request, DeviceBootstrap.Request) : {}
}

async function observeSessionAssurance(tenantId: string, request: Request, freshSignIn: boolean) {
  const authorization = request.headers.get("authorization")
  try {
    const issuer = AgentSessionAssurance.issuerOf(authorization, env().ADMIN_CONSOLE_URL)
    if (issuer !== null && issuer !== AgentSessionAssurance.LOCAL_ISSUER) {
      const observed = AgentSessionAssurance.observe(authorization)
      const context = AgentSessionAssurance.context(authorization, freshSignIn, nowMs())
      await AgentSessionAssurance.recordObservation(tenantId, issuer, observed, context)
    }
    return await AgentSessionAssurance.readForAgents(tenantId, issuer, await IdentityProviderIssuer.current())
  } catch (error) {
    logger.warn("agent session assurance could not be recorded", { error })
    return "unknown"
  }
}

async function servedBootstrap(
  audience: BootstrapAudience,
  body: ManagedConfigV2.BootstrapBody,
  etag: string,
): Promise<{ readonly body: ManagedConfigV2.BootstrapBody; readonly etag: string }> {
  if (audience === "agent") return { body, etag }
  const logging = await loadWebuiLogging(body.tenant.id)
  return { body: WebuiBootstrap.project(body, logging), etag: await computeETag({ etag, audience }) }
}

export const POST: RequestHandler = async ({ request, url }) => {
  try {
    const caller = await requireDeviceCaller(request, "bootstrap")
    if (caller.kind === "respond") return caller.response
    const { auth, enrollment } = caller
    const tenantId = auth.tenantId
    const bootstrap = await readBootstrapRequest(request)
    const agentSessionAssurance = await observeSessionAssurance(tenantId, request, bootstrap.freshSignIn === true)
    const licenseCtx = await getEffectiveLicenseContext(tenantId)
    const hostname = agentHostnameParam(url)
    const audience = bootstrapAudienceOfRequest(request, auth.clientId, IdentityProviderStore.webuiClientId())
    logger.debug("bootstrap request", { tenantId, userId: auth.userId, hostname, audience })

    const [tenants, existingUser, roles] = await Promise.all([
      db().select().from(tenantTable).where(eq(tenantTable.id, tenantId)).limit(1),
      findBootstrapCaller(tenantId, auth.userId, auth.subjectSpace),
      db().select().from(roleTable).where(eq(roleTable.tenantId, tenantId)),
    ])
    const tenant = tenants[0]
    if (!tenant) {
      return apiErrorResponse({ status: 404, message: "Tenant not found" })
    }

    const user =
      existingUser ??
      (await provisionBootstrapCaller(tenantId, { subject: auth.userId, email: auth.email, groups: auth.roles }))
    if (auth.bearerAuthTime !== undefined) {
      await recordInteractiveSignIn({
        tenantId,
        subject: user.id,
        subjectSpace: CONSOLE_SUBJECT_SPACE,
        groups: auth.roles,
        guest: guestFromToken(bearerOf(request)),
        at: new Date(auth.bearerAuthTime * 1000),
      })
    }

    const matchedRoles = await matchRolesForTenantSubject({
      tenantId,
      subjectId: roleSubjectOf(auth),
      groups: auth.roles,
      roles,
    })
    const matchedRoleIds = matchedRoles.map((role) => role.id)
    const agentsMd = await resolveEffectiveAgentsMd({ tenantId, userId: user.id, matchedRoleIds })
    const elevatedExecution = await resolveElevatedExecution({
      tenantId,
      subject: user.id,
      userId: user.id,
      roleIds: matchedRoleIds,
      enrollment,
      reportedHostname: hostname ?? null,
    })
    const departmentIds = await callerDepartmentIds(tenantId, user.id)
    const config = await buildManagedConfig({
      tenant,
      user: { id: user.id, idpUserId: user.idpUserId },
      idpUserId: user.idpUserId ?? auth.userId,
      matchedRoles,
      licenseCtx,
      hostname,
      agentsMd,
      seedDefaults: true,
      auditRecording: await resolveDeviceAuditRecording(tenantId, licenseCtx, enrollment),
      elevatedExecution,
      departmentIds,
    })

    const responseBody: ManagedConfigV2.BootstrapBody = {
      tenant: {
        id: tenant.id,
        name: tenant.name,
        enabled: tenant.enabled,
        idpDirectoryId: tenant.idpDirectoryId,
        configTtlHours: tenant.configTtlHours,
        configSigningPublicKey: await loadActivePublicKey(tenant.id),
        ...SessionTimeoutPolicy.agentTimeouts(tenant),
        agentSessionAssurance,
      },
      user: {
        id: user.id,
        entraObjectId: user.entraObjectId,
        email: user.email,
        displayName: user.displayName,
        enabled: user.enabled,
        roles: matchedRoles.map((role) => ({ id: role.id, name: role.name })),
      },
      config: config.body,
    }

    const served = await servedBootstrap(audience, responseBody, config.etag)
    const rawBody = JSON.stringify(served.body)
    return new Response(rawBody, {
      headers: {
        ...enrollment.responseHeaders,
        "Content-Type": "application/json",
        ETag: served.etag,
        [ConfigSignature.SIGNATURE_HEADER]: await signAgentConfigResponse({
          tenantId: tenant.id,
          userId: user.id,
          typ: "bootstrap",
          version: served.body.config.version,
          rawBody,
          request,
        }),
      },
    })
  } catch (e) {
    logger.error("bootstrap failed", { error: e })
    return handleError(e)
  }
}
