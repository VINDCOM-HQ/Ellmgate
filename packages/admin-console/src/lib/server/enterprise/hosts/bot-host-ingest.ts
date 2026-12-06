import type { BotHostIngestInput, BotHostIngestOutcome } from "@vindcom/platform-core/enterprise-contracts/bot-host"
import { ApiError, handleError } from "#lib/server/api-utils.ts"
import { fingerprint, ingestOnce, readIdempotencyKey } from "#lib/server/operational-log-idempotency.ts"

function ownedBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy
}

export async function botHostIngestOnce(input: BotHostIngestInput): Promise<BotHostIngestOutcome> {
  try {
    const idempotencyKey = readIdempotencyKey(input.request)
    const bodyFingerprint = await fingerprint(ownedBytes(input.bytes))
    const outcome = await ingestOnce(input.scope, idempotencyKey, bodyFingerprint, input.ingest)
    return { kind: "stored", accepted: outcome.accepted, replayed: outcome.replayed }
  } catch (error) {
    if (error instanceof ApiError && error.status < 500) return { kind: "refused", response: handleError(error) }
    throw error
  }
}
