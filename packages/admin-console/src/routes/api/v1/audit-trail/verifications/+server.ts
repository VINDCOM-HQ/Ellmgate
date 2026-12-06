import { requireRole } from "#lib/server/auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { requireAuditTrailLicense } from "#lib/server/observability-license.ts"
import { ApiError, handleError } from "#lib/server/api-utils.ts"
import { verifyAuditChain, type AuditChainReport } from "#lib/server/audit-chain-verify.ts"
import type { RequestHandler } from "./$types"

const running = new Set<string>()

async function runExclusive(tenantId: string): Promise<AuditChainReport> {
  if (running.has(tenantId)) throw new ApiError(409, "Audit trail verification is already running")
  running.add(tenantId)
  try {
    return await verifyAuditChain(tenantId)
  } finally {
    running.delete(tenantId)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    await requireAuditTrailLicense(auth.tenantId)
    const report = await runExclusive(auth.tenantId)
    await auditLog(auth, request, 200, {
      action: "verify",
      resource: "audit_trail",
      details: {
        ok: report.ok,
        checkedRows: report.checkedRows,
        lastSeq: report.lastSeq,
        headHash: report.headHash,
        brokenAt: report.brokenAt,
      },
    })
    return Response.json({ data: report }, { headers: { "cache-control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}
