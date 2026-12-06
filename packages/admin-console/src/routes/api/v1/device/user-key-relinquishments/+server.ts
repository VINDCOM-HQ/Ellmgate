import { nowMs } from "@vindcom/admin-console-core/clock"
import { eq } from "drizzle-orm"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import { withTenantDbTransaction } from "#db"
import { enrollmentUserKeyTable } from "#schema"
import { handleError } from "#lib/server/api-utils.ts"
import { logger } from "#lib/server/server-logger.ts"
import { allowEnrollmentRequest, trustedClientAddress } from "#lib/server/enrollment/rate-limits.ts"
import { readBoundedText } from "#lib/server/enrollment/request-body.ts"
import { NO_STORE, invalidRequestResponse, rateLimitedResponse } from "#lib/server/enrollment/http.ts"

const UNREADABLE_RELINQUISHMENT = [
  { path: "", message: "The body must be a signed relinquishment document within the size limit" },
] as const
import { fixedErrorResponse } from "#lib/server/enrollment/user-key-http.ts"
import { relinquishUserKey, type RelinquishDeps } from "#lib/server/enrollment/user-key-relinquish.ts"
import { closeUserKeysInTx } from "#lib/server/enrollment/user-key-revocation.ts"
import { systemActor } from "#lib/server/enrollment/user-key-audit.ts"
import { findUserKeyRecord, userKeyProofDeps } from "#lib/server/enrollment/user-key-store.ts"
import type { RequestHandler } from "./$types"

function relinquishDeps(clientAddress: string): RelinquishDeps {
  return {
    findUserKey: findUserKeyRecord,
    proofDeps: (key) => ({
      ...userKeyProofDeps({ tenantId: key.tenantId, subject: null, clientAddress }),
      findUserKey: async (userKeyId) => (userKeyId === key.id ? key : null),
    }),
    allow: (userKeyId) => allowEnrollmentRequest("relinquish", { subject: userKeyId }),
    close: async (key, reason) => {
      await withTenantDbTransaction(key.tenantId, (tx) =>
        closeUserKeysInTx(tx, {
          tenantId: key.tenantId,
          filter: eq(enrollmentUserKeyTable.id, key.id),
          status: "relinquished",
          reason,
          actor: systemActor(clientAddress),
          closedBy: null,
          now: new Date(nowMs()),
        }),
      )
    },
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const clientAddress = trustedClientAddress(request)
    if (!(await allowEnrollmentRequest("relinquish", { address: clientAddress, global: true }))) {
      return rateLimitedResponse()
    }
    const raw = await readBoundedText(request, UserKeyProtocol.MAX_RELINQUISH_BYTES)
    const body = raw === null ? null : UserKeyProtocol.parseRelinquishBody(raw.trim())
    if (!body) return invalidRequestResponse(UNREADABLE_RELINQUISHMENT)

    const outcome = await relinquishUserKey(relinquishDeps(clientAddress), request.headers, body)
    if (outcome.kind === "refused" && outcome.status === 429) return rateLimitedResponse()
    if (outcome.kind === "refused") {
      logger.warn("user key relinquish refused", { reason: outcome.reason, clientAddress })
      return fixedErrorResponse(outcome.status, outcome.code)
    }
    if (outcome.changed) {
      logger.info("user key relinquished", {
        userKeyId: outcome.response.userKeyId,
        reason: body.reason ?? "relinquished",
      })
    }
    return Response.json(UserKeyProtocol.RelinquishResponse.parse({ data: outcome.response }), { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
