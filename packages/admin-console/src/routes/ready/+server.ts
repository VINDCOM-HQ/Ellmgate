import { SystemHealth } from "@vindcom/platform-core/schemas/system-health"
import { logger } from "#lib/server/server-logger.ts"
import { probeDatabase } from "#lib/server/system-probes.ts"
import type { RequestHandler } from "./$types"

const READY: SystemHealth.Readiness = { status: "ok" }
const DATABASE_UNAVAILABLE: SystemHealth.Readiness = { status: "unavailable", dependency: "database" }

export const GET: RequestHandler = async () => {
  const database = await probeDatabase()
  if (database.state === "connected") {
    return Response.json(READY, { headers: { "cache-control": "no-store" } })
  }
  logger.warn("readiness check failed", { dependency: "database" })
  return Response.json(DATABASE_UNAVAILABLE, {
    status: 503,
    headers: { "cache-control": "no-store", "retry-after": String(SystemHealth.READY_RETRY_AFTER_SECONDS) },
  })
}
