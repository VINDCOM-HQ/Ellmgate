import { beforeEach, describe, expect, test } from "bun:test"

export type KeyedSend = (key: string | null) => Promise<Response>

export function freshIdempotencyKey(): string {
  return crypto.randomUUID()
}

async function errorCode(response: Response): Promise<string | null> {
  const header = response.headers.get("x-ellmgate-error-code")
  if (header) return header
  const body: unknown = await response.json().catch(() => null)
  if (typeof body !== "object" || body === null || !("error" in body)) return null
  const error = body.error
  if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string") {
    return error.code
  }
  return null
}

export function describeIngestIdempotency(
  route: string,
  send: KeyedSend,
  sendDifferentBody: KeyedSend,
  storedCount?: () => number,
): void {
  describe(`${route}: Idempotency-Key`, () => {
    beforeEach(async () => {
      const store = await import("#lib/server/operational-log-idempotency.ts")
      store.useDedupeStore(store.createMemoryDedupeStore())
    })

    test("answers 202 first and replays the original body with 200 for the same key and body", async () => {
      const key = freshIdempotencyKey()
      const first = await send(key)
      expect(first.status).toBe(202)
      const firstBody = await first.json()
      const storedOnce = storedCount?.()
      const replay = await send(key)
      expect(replay.status).toBe(200)
      expect(await replay.json()).toEqual(firstBody)
      if (storedCount) expect(storedCount()).toBe(storedOnce ?? 0)
    })

    test("refuses a reused key with a different body with 409 idempotency_key_reused", async () => {
      const key = freshIdempotencyKey()
      expect((await send(key)).status).toBe(202)
      const reused = await sendDifferentBody(key)
      expect(reused.status).toBe(409)
      expect(await errorCode(reused)).toBe("idempotency_key_reused")
    })

    test("refuses a missing or malformed key with 400 and stores nothing", async () => {
      const before = storedCount?.() ?? 0
      const missing = await send(null)
      expect(missing.status).toBe(400)
      expect(await errorCode(missing)).toBe("idempotency_key_required")
      const malformed = await send("short")
      expect(malformed.status).toBe(400)
      expect(await errorCode(malformed)).toBe("invalid_idempotency_key")
      if (storedCount) expect(storedCount()).toBe(before)
    })
  })
}
