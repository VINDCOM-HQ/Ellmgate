import { rotateRecoveryKeyRoute } from "#lib/server/disaster-recovery/recovery-key-http.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = ({ request }) => rotateRecoveryKeyRoute(request)
