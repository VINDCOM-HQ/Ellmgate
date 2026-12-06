import { beforeEach, describe, expect, it } from "bun:test"
import { createMemoryDedupeStore, useDedupeStore } from "#lib/server/operational-log-idempotency.ts"
import { botHostIngestOnce } from "./bot-host-ingest"

const SCOPE = "bot-host-audit:tenant:replica"
const KEY = "0190f5d4-7c2a-7b3e-9f10-2a4b6c8d0e1f"
const encoder = new TextEncoder()

function request(idempotencyKey: string | null): Request {
  const headers = new Headers({ "content-type": "application/json" })
  if (idempotencyKey !== null) headers.set("idempotency-key", idempotencyKey)
  return new Request("https://console.example.com/api/v1/device/bot-host/audit-events", { method: "POST", headers })
}

function counter() {
  const calls = { count: 0 }
  return {
    calls,
    ingest: async () => {
      calls.count += 1
      return 2
    },
  }
}

async function refusalCode(outcome: Awaited<ReturnType<typeof botHostIngestOnce>>): Promise<string | null> {
  if (outcome.kind !== "refused") return null
  return ((await outcome.response.json()) as { error: { code: string } }).error.code
}

beforeEach(() => {
  useDedupeStore(createMemoryDedupeStore())
})

describe("botHostIngestOnce", () => {
  it("stores the first delivery and replays the same batch without ingesting it again", async () => {
    const { calls, ingest } = counter()
    const bytes = encoder.encode('{"epoch":7}')
    expect(await botHostIngestOnce({ request: request(KEY), scope: SCOPE, bytes, ingest })).toEqual({
      kind: "stored",
      accepted: 2,
      replayed: false,
    })
    expect(await botHostIngestOnce({ request: request(KEY), scope: SCOPE, bytes, ingest })).toEqual({
      kind: "stored",
      accepted: 2,
      replayed: true,
    })
    expect(calls.count).toBe(1)
  })

  it("refuses a missing or malformed key with 400 before ingesting", async () => {
    const { calls, ingest } = counter()
    const bytes = encoder.encode("{}")
    const missing = await botHostIngestOnce({ request: request(null), scope: SCOPE, bytes, ingest })
    expect(missing.kind === "refused" && missing.response.status).toBe(400)
    expect(await refusalCode(missing)).toBe("idempotency_key_required")
    const malformed = await botHostIngestOnce({ request: request("short"), scope: SCOPE, bytes, ingest })
    expect(await refusalCode(malformed)).toBe("invalid_idempotency_key")
    expect(calls.count).toBe(0)
  })

  it("refuses a reused key with a different batch with 409 idempotency_key_reused", async () => {
    const { calls, ingest } = counter()
    await botHostIngestOnce({ request: request(KEY), scope: SCOPE, bytes: encoder.encode('{"epoch":7}'), ingest })
    const reused = await botHostIngestOnce({
      request: request(KEY),
      scope: SCOPE,
      bytes: encoder.encode('{"epoch":8}'),
      ingest,
    })
    expect(reused.kind === "refused" && reused.response.status).toBe(409)
    expect(await refusalCode(reused)).toBe("idempotency_key_reused")
    expect(calls.count).toBe(1)
  })

  it("keeps keys apart per scope, so another replica's key never replays this one", async () => {
    const { calls, ingest } = counter()
    const bytes = encoder.encode('{"epoch":7}')
    await botHostIngestOnce({ request: request(KEY), scope: SCOPE, bytes, ingest })
    const other = await botHostIngestOnce({ request: request(KEY), scope: `${SCOPE}-other`, bytes, ingest })
    expect(other).toEqual({ kind: "stored", accepted: 2, replayed: false })
    expect(calls.count).toBe(2)
  })

  it("keeps nothing under the key when ingest fails, so a retry is stored", async () => {
    const bytes = encoder.encode('{"epoch":7}')
    const failing = async (): Promise<number> => {
      throw new Error("database down")
    }
    expect(botHostIngestOnce({ request: request(KEY), scope: SCOPE, bytes, ingest: failing })).rejects.toThrow(
      "database down",
    )
    const { ingest } = counter()
    expect(await botHostIngestOnce({ request: request(KEY), scope: SCOPE, bytes, ingest })).toEqual({
      kind: "stored",
      accepted: 2,
      replayed: false,
    })
  })
})
