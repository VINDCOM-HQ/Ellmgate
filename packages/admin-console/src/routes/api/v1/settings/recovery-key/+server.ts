import { generateRecoveryKey, recoveryKeyStatus } from "#lib/server/disaster-recovery/recovery-key-http.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = ({ request }) => recoveryKeyStatus(request)

export const POST: RequestHandler = ({ request }) => generateRecoveryKey(request)
