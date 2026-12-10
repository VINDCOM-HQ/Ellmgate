import { z } from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { handleError, parseBody, parseInput } from "#lib/server/api-utils.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { createdOnce } from "#lib/server/created-once.ts"
import {
  enrichIntegrationKeyInfo,
  loadAssignedUserSummaries,
  rotateIntegrationKeyToken,
} from "#lib/server/integration-access-key.ts"
import type { RequestHandler } from "./$types"
import { IntegrationAccessKey } from "@vindcom/platform-core/schemas/integration-access-key"

const KeyId = z.string().uuid()
const KEY_PATH_PREFIX = "/api/v1/integration-access-keys/"

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const keyId = parseInput(KeyId, params.id)
    const body = request.headers.get("content-type")?.includes("application/json")
      ? await parseBody(request, IntegrationAccessKey.Rotate.strict())
      : IntegrationAccessKey.Rotate.strict().parse({})
    return await createdOnce(
      "integration-access-keys.rotations",
      request,
      auth,
      { keyId, ...body },
      async () => {
        const rotated = await rotateIntegrationKeyToken({ keyId, tenantId: auth.tenantId, ...body })
        const assignedUsers = await loadAssignedUserSummaries(
          rotated.row.assignedUserId ? [rotated.row.assignedUserId] : [],
        )
        const data = enrichIntegrationKeyInfo(rotated.row, assignedUsers)

        await recordConsoleChange(auth, request, 201, {
          resourceId: keyId,
          fields: ["tokenHash", "previousTokenHash", "previousTokenExpiresAt", "rotatedAt"],
        })

        return Response.json(
          { data: { ...data, plaintextToken: rotated.plaintextToken } },
          {
            status: 201,
            headers: { "Cache-Control": "no-store", Location: `${KEY_PATH_PREFIX}${encodeURIComponent(keyId)}` },
          },
        )
      },
      { secretFields: ["plaintextToken"] },
    )
  } catch (e) {
    return handleError(e)
  }
}
