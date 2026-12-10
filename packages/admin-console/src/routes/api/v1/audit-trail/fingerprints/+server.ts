import z from "zod"
import { AuditFingerprint } from "@vindcom/platform-core/security/audit-fingerprint"
import { validateCsrf } from "#lib/server/auth.ts"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { ApiError, handleError, parseBody } from "#lib/server/api-utils.ts"
import { auditLog } from "#lib/server/audit.ts"
import { requireAuditTrailLicense } from "#lib/server/observability-license.ts"
import { auditFingerprintKeys } from "#lib/server/audit-fingerprint-keys.ts"
import {
  FINGERPRINT_LOOKUP_RETRY_AFTER_SECONDS,
  allowFingerprintLookup,
} from "#lib/server/audit-fingerprint-lookup-limit.ts"
import { AUDIT_TRAIL_VIEW_PERMISSIONS } from "#lib/access-permissions.ts"
import type { RequestHandler } from "./$types"

const LookupBody = z
  .strictObject({
    kind: AuditFingerprint.Kind,
    values: z
      .array(
        z
          .string()
          .min(1)
          .max(AuditFingerprint.MAX_VALUE_CHARS)
          .refine((value) => !value.includes("\0")),
      )
      .min(1)
      .max(AuditFingerprint.MAX_VALUES),
  })
  .superRefine((body, context) => {
    if (body.kind !== "pattern") return
    body.values.forEach((value, index) => {
      if (!AuditFingerprint.isPatternValue(value)) {
        context.addIssue({ code: "custom", path: ["values", index], message: "A pattern cannot contain U+001E" })
      }
    })
  })

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAnyPermission(request, AUDIT_TRAIL_VIEW_PERMISSIONS)
    if (auth.session) validateCsrf(request, auth.session)
    await requireAuditTrailLicense(auth.tenantId)
    if (!(await allowFingerprintLookup(auth.tenantId, auth.userId))) {
      throw new ApiError(429, "Too many fingerprint lookups. Wait a minute and try again.", "rate_limited", {
        retryAfterSeconds: FINGERPRINT_LOOKUP_RETRY_AFTER_SECONDS,
      })
    }
    const body = await parseBody(request, LookupBody)
    const keys = await auditFingerprintKeys(auth.tenantId)
    const fingerprints = AuditFingerprint.candidates(body.kind, keys, body.values)
    await auditLog(auth, request, 200, {
      resource: "audit_trail",
      action: "audit_trail.fingerprint_lookup",
      details: { kind: body.kind, valueCount: body.values.length, keyVersions: keys.map((key) => key.version) },
    })
    return Response.json({ data: { fingerprints } }, { headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}
