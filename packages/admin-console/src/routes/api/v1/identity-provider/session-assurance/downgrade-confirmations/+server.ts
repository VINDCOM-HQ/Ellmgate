import { confirmSessionAssuranceDowngrade } from "#lib/server/session-assurance-http.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = ({ request }) => confirmSessionAssuranceDowngrade(request)
