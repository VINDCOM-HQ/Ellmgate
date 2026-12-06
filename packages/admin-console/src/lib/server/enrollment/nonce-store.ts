import { createHash } from "node:crypto"
import { getCommandClient } from "#lib/server/redis.ts"

export type NonceScope = "enroll" | "device" | "user-key" | "user-key-reg" | "bot"

const PREFIX = "enrollment-nonce:"

export class NonceStoreUnavailableError extends Error {
  constructor() {
    super("Nonce store unavailable")
    this.name = "NonceStoreUnavailableError"
  }
}

export function nonceKey(scope: NonceScope, value: string): string {
  return `${PREFIX}${scope}:${createHash("sha256").update(value, "utf8").digest("hex")}`
}

export async function reserveNonce(scope: NonceScope, value: string, ttlSeconds: number): Promise<boolean> {
  const redis = await getCommandClient()
  if (!redis) throw new NonceStoreUnavailableError()
  const result = await redis.set(nonceKey(scope, value), "1", "EX", ttlSeconds, "NX")
  return result === "OK"
}
