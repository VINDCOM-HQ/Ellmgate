import { evaluationsRoute } from "#lib/server/evaluations-route.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = (event) => evaluationsRoute(event, "evals/runs/[id]", "GET")
export const DELETE: RequestHandler = (event) => evaluationsRoute(event, "evals/runs/[id]", "DELETE")
