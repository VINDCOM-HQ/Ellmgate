import { z } from "zod"
import type { RequestHandler } from "./$types"
import { requireRole } from "#lib/server/auth.ts"
import { apiErrorResponse, handleError } from "#lib/server/api-utils.ts"
import { auditLog } from "#lib/server/audit.ts"
import { resolveTenantActivationAccess } from "#lib/server/license-sync.ts"
import { activationRequestHeaders } from "#lib/server/activation-http.ts"
import { readCappedText } from "@vindcom/platform-core/http/capped-body"

const NO_STORE = { "Cache-Control": "no-store" }
const ACTIVATION_TIMEOUT_MS = 15_000
const MAX_KEYS_REPLY_BYTES = 262_144

const DeploymentPublicKeys = z.object({
  data: z.object({
    keys: z
      .array(
        z.object({
          kid: z.string().min(1).max(128),
          publicKeyPem: z.string().min(1),
          status: z.enum(["active", "retired"]),
        }),
      )
      .max(64),
  }),
})

function activationServerFailed(): Response {
  return apiErrorResponse(
    { status: 502, code: "activation_server_failed", message: "The activation server did not return the keys" },
    NO_STORE,
  )
}

async function fetchDeploymentKeys(activationServerUrl: string, tenantApiKey: string): Promise<unknown> {
  try {
    const response = await fetch(`${activationServerUrl}/api/v1/deployment/public-key`, {
      headers: activationRequestHeaders({ Authorization: `Bearer ${tenantApiKey}`, Accept: "application/json" }),
      redirect: "error",
      signal: AbortSignal.timeout(ACTIVATION_TIMEOUT_MS),
    })
    if (!response.ok) return null
    const text = await readCappedText(response, MAX_KEYS_REPLY_BYTES)
    return text === null ? null : JSON.parse(text)
  } catch {
    return null
  }
}

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_platform", "view_configuration"])
    await auditLog(auth, request, 200, { forceLog: true })

    const access = await resolveTenantActivationAccess(auth.tenantId)
    if (!access) return Response.json({ data: [] }, { headers: NO_STORE })

    const parsed = DeploymentPublicKeys.safeParse(
      await fetchDeploymentKeys(access.activationServerUrl, access.tenantApiKey),
    )
    if (!parsed.success) return activationServerFailed()
    return Response.json({ data: parsed.data.data.keys }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
