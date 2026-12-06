import { beforeEach, describe, expect, test } from "bun:test"
import { createMemoryDedupeStore, useDedupeStore } from "./operational-log-idempotency"
import { MAX_LOG_BATCH_BYTES, acceptedResponse, ingestLogBatch, readLogBatch } from "./operational-log-http"

const KEY = "0192f1c2-7a4e-7b1d-9c3a-5e6f7a8b9c0d"
const entry = { occurredAt: "2026-11-16T00:00:00.000Z", level: "info", message: "m", service: "gateway" }

function post(body: BodyInit, key: string | null = KEY): Request {
  const headers = new Headers({ "content-type": "application/json" })
  if (key !== null) headers.set("idempotency-key", key)
  return new Request("http://localhost", { method: "POST", body, headers })
}

beforeEach(() => useDedupeStore(createMemoryDedupeStore()))

describe("bounded telemetry body", () => {
  test("uses the shared batch budget below one MiB", () => {
    expect(MAX_LOG_BATCH_BYTES).toBe(524_288)
  })

  test("rejects streamed oversized input before consuming the rest", async () => {
    let reads = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        reads += 1
        controller.enqueue(new Uint8Array(MAX_LOG_BATCH_BYTES))
      },
    })
    await expect(readLogBatch(post(body))).rejects.toMatchObject({ status: 413, code: "payload_too_large" })
    expect(reads).toBeLessThanOrEqual(3)
  })

  test("rejects malformed JSON", async () => {
    await expect(readLogBatch(post("{"))).rejects.toMatchObject({ status: 400 })
  })

  test("needs an Idempotency-Key before reading the body", async () => {
    await expect(readLogBatch(post(JSON.stringify({ entries: [entry] }), null))).rejects.toMatchObject({
      status: 400,
      code: "idempotency_key_required",
    })
  })

  test("reports which entry was refused", async () => {
    const refused = readLogBatch(post(JSON.stringify({ entries: [entry, { ...entry, level: "fatal" }] })))
    await expect(refused).rejects.toMatchObject({
      status: 400,
      code: "invalid_request",
      details: { issues: [expect.objectContaining({ path: "entries.1.level" })] },
    })
  })
})

describe("accepted ingest", () => {
  test("answers 202 with the data envelope, and 200 with the original count on replay", async () => {
    const body = JSON.stringify({ entries: [entry, entry] })
    const first = await ingestLogBatch("gateway", await readLogBatch(post(body)), async (batch) => batch.entries.length)
    expect(first.status).toBe(202)
    expect(first.headers.get("cache-control")).toBe("no-store")
    expect(await first.json()).toEqual({ data: { accepted: 2 } })
    const replay = await ingestLogBatch("gateway", await readLogBatch(post(body)), async () => 99)
    expect(replay.status).toBe(200)
    expect(await replay.json()).toEqual({ data: { accepted: 2 } })
  })

  test("the accepted body has exactly the data member", async () => {
    expect(await acceptedResponse(0).json()).toEqual({ data: { accepted: 0 } })
  })
})
