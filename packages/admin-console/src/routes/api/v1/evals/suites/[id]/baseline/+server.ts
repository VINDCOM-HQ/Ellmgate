import { evaluationsRoute } from "#lib/server/evaluations-route.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = (event) => evaluationsRoute(event, "evals/suites/[id]/baseline", "POST")
