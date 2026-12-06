import type { SystemHealth } from "@vindcom/platform-core/schemas/system-health"
import type { RequestHandler } from "./$types"

const LIVE: SystemHealth.Liveness = { status: "ok" }

export const GET: RequestHandler = () => Response.json(LIVE, { headers: { "cache-control": "no-store" } })
