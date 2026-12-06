import { createHash } from "node:crypto"
import { z } from "zod"
import { generateOpaqueToken } from "../oidc-authz"
import { getCommandClient } from "../redis"

export namespace ChallengeSession {
  export const TTL_SECONDS = 300
  export const MAX_ATTEMPTS = 5
  const PREFIX = "oidc:challenge-session:"

  export const Data = z.strictObject({
    clientId: z.string().min(1).max(256),
    tenantId: z.string().min(1).max(64),
    userId: z.string().min(1).max(320),
    credentialVersion: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    attempts: z.number().int().nonnegative().max(MAX_ATTEMPTS),
  })
  export type Data = z.infer<typeof Data>

  function key(handle: string): string {
    return `${PREFIX}${createHash("sha256").update(handle, "utf8").digest("hex")}`
  }

  async function redis() {
    const client = await getCommandClient()
    if (!client) throw new Error("Redis unavailable for sign-in sessions")
    return client
  }

  function parse(raw: string | null): Data | null {
    if (!raw) return null
    try {
      const parsed = Data.safeParse(JSON.parse(raw))
      return parsed.success ? parsed.data : null
    } catch {
      return null
    }
  }

  export async function start(data: Omit<Data, "attempts">): Promise<string> {
    const handle = generateOpaqueToken()
    await (await redis()).set(key(handle), JSON.stringify({ ...data, attempts: 0 }), "EX", TTL_SECONDS)
    return handle
  }

  export async function take(handle: string): Promise<{ readonly data: Data; readonly ttlSeconds: number } | null> {
    const client = await redis()
    const sessionKey = key(handle)
    const ttlSeconds = await client.ttl(sessionKey)
    const data = parse(await client.getdel(sessionKey))
    return data ? { data, ttlSeconds: Math.min(Math.max(ttlSeconds, 1), TTL_SECONDS) } : null
  }

  export async function retry(handle: string, data: Data, ttlSeconds: number): Promise<boolean> {
    const attempts = data.attempts + 1
    if (attempts >= MAX_ATTEMPTS) return false
    await (await redis()).set(key(handle), JSON.stringify({ ...data, attempts }), "EX", ttlSeconds)
    return true
  }
}
