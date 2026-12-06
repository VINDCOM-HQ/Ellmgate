import { evaluationsRoute } from "#lib/server/evaluations-route.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = (event) => evaluationsRoute(event, "evals/schedules", "GET")
export const POST: RequestHandler = (event) => evaluationsRoute(event, "evals/schedules", "POST")
