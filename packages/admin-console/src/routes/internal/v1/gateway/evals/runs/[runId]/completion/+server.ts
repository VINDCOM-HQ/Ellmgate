import { evaluationsGatewayRunRoute } from "#lib/server/evaluations-route.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async (event) => evaluationsGatewayRunRoute(event, "completion")
