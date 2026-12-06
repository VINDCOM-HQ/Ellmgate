import { discoveryResponse } from "#lib/server/local-issuer-discovery-http.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = ({ params }) => discoveryResponse(params.issuerPath)
