import { setSessionAssurancePin } from "#lib/server/session-assurance-http.ts"
import type { RequestHandler } from "./$types"

export const PUT: RequestHandler = ({ request }) => setSessionAssurancePin(request)
