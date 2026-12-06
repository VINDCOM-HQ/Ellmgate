import { beforeEach, describe, expect, mock, test } from "bun:test"
import { GatewayRecordsApi } from "@vindcom/platform-core/internal-api/gateway-records"
import { handleError } from "#lib/server/api-utils.ts"
import { createMemoryDedupeStore, useDedupeStore } from "#lib/server/operational-log-idempotency.ts"
import { answerInternalIngest, readInternalIngest } from "./internal-ingest"

const KEY = "0192f1c2-7a4e-7b1d-9c3a-5e6f7a8b9c0d"
const EVENT = {
  surface: "chat",
  category: "pii",
  action: "redact",
  matchCount: 2,
}

function post(body: unknown, key: string | null = KEY): Request {
  const headers = new Headers({ "content-type": "application/json" })
  if (key !== null) headers.set("idempotency-key", key)
  return new Request("http://localhost/internal/v1/gateway/dlp-events", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
}

async function ingest(request: Request, store = mock(async () => ({ accepted: 1 }))): Promise<Response> {
  try {
    const read = await readInternalIngest(request, GatewayRecordsApi.DlpEvent, 4096)
    return await answerInternalIngest("gateway.dlpEvent", read, store)
  } catch (error) {
    return handleError(error)
  }
}

beforeEach(() => {
  useDedupeStore(createMemoryDedupeStore())
})

describe("internal ingest with an Idempotency-Key", () => {
  test("answers 202 with the contract body the first time and 200 with the same body on a replay", async () => {
    const store = mock(async () => ({ accepted: 1 }))
    const first = await ingest(post(EVENT), store)
    expect(first.status).toBe(202)
    expect(first.headers.get("cache-control")).toBe("no-store")
    expect(await first.json()).toEqual({ data: { accepted: 1 } })
    const replay = await ingest(post(EVENT), store)
    expect(replay.status).toBe(200)
    expect(await replay.json()).toEqual({ data: { accepted: 1 } })
    expect(store).toHaveBeenCalledTimes(1)
  })

  test("refuses the same key with a different body with 409 idempotency_key_reused", async () => {
    await ingest(post(EVENT))
    const reused = await ingest(post({ ...EVENT, matchCount: 3 }))
    expect(reused.status).toBe(409)
    expect(reused.headers.get("x-ellmgate-error-code")).toBe("idempotency_key_reused")
  })

  test("requires a well-formed key before reading the body", async () => {
    const missing = await ingest(post(EVENT, null))
    expect(missing.status).toBe(400)
    expect(missing.headers.get("x-ellmgate-error-code")).toBe("idempotency_key_required")
    const malformed = await ingest(post(EVENT, "short"))
    expect(malformed.status).toBe(400)
    expect(malformed.headers.get("x-ellmgate-error-code")).toBe("invalid_idempotency_key")
  })

  test("refuses an invalid, unknown-field or oversized body without storing anything", async () => {
    const store = mock(async () => ({ accepted: 1 }))
    expect((await ingest(post("{not json"), store)).status).toBe(400)
    expect((await ingest(post({ ...EVENT, tenantId: "x" }), store)).status).toBe(400)
    expect((await ingest(post({ ...EVENT, surface: "x".repeat(5000) }), store)).status).toBe(413)
    expect(store).not.toHaveBeenCalled()
  })

  test("releases the key when storing fails, so the sender's retry with the same key is stored", async () => {
    const failing = mock(async (): Promise<{ accepted: number }> => {
      throw new Error("store down")
    })
    expect((await ingest(post(EVENT), failing)).status).toBe(500)
    expect((await ingest(post(EVENT))).status).toBe(202)
  })

  test("refuses to answer a route the contract does not mark as idempotent", async () => {
    const read = await readInternalIngest(post(EVENT), GatewayRecordsApi.DlpEvent, 4096)
    await expect(answerInternalIngest("gateway.license", read, async () => ({ accepted: 1 }))).rejects.toThrow()
  })
})
