import { evaluationsRoute } from "#lib/server/evaluations-route.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = (event) => evaluationsRoute(event, "eval-config", "GET")
export const PATCH: RequestHandler = (event) => evaluationsRoute(event, "eval-config", "PATCH")
