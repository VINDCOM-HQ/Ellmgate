import { evaluationsRoute } from "#lib/server/evaluations-route.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = (event) => evaluationsRoute(event, "evals/runs/[id]/cancellation", "POST")
