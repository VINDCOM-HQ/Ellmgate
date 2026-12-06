import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import { requireRole } from "#lib/server/auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { loadActivePublicKey } from "#lib/server/config-signing-keys.ts"
import { canonicalConsoleUrl } from "#lib/server/enrollment/console-origin.ts"
import { NO_STORE } from "#lib/server/enrollment/http.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_devices", "view_configuration"])
    const signingKey = await loadActivePublicKey(auth.tenantId)
    const identity: EnrollmentToken.DeploymentIdentity = {
      deploymentId: auth.tenantId,
      consoleUrl: canonicalConsoleUrl(),
      signingKey,
      pinnedKey: `${signingKey.kid}:${signingKey.publicKey}`,
      deploymentFingerprint: await EnrollmentProtocol.deploymentFingerprint(auth.tenantId, signingKey),
    }
    return Response.json({ data: EnrollmentToken.DeploymentIdentity.parse(identity) }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
