import { evaluationsRoute } from "#lib/server/evaluations-route.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = (event) => evaluationsRoute(event, "evals/suites/[id]", "GET")
export const PATCH: RequestHandler = (event) => evaluationsRoute(event, "evals/suites/[id]", "PATCH")
export const DELETE: RequestHandler = (event) => evaluationsRoute(event, "evals/suites/[id]", "DELETE")
