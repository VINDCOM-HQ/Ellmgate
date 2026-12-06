import { beforeEach, describe, expect, it } from "bun:test"
import { createMemoryDedupeStore, useDedupeStore } from "#lib/server/operational-log-idempotency.ts"
import { createdOnce } from "#lib/server/created-once.ts"

const CALLER = { tenantId: "11111111-1111-4111-8111-111111111111", userId: "user-1" }
const OTHER_CALLER = { tenantId: "22222222-2222-4222-8222-222222222222", userId: "user-2" }

function request(key: string | null): Request {
  const headers: Record<string, string> = key === null ? {} : { "idempotency-key": key }
  return new Request("https://console.example.test/api/v1/widgets", { method: "POST", headers })
}

function counter() {
  const state = { created: 0 }
  const create = async () => {
    state.created += 1
    return Response.json(
      { data: { id: `w-${state.created}`, token: "one-time-secret" } },
      { status: 201, headers: { Location: `/api/v1/widgets/w-${state.created}` } },
    )
  }
  return { state, create }
}

beforeEach(() => {
  useDedupeStore(createMemoryDedupeStore())
})

describe("createdOnce", () => {
  it("creates every time when no Idempotency-Key is sent", async () => {
    const { state, create } = counter()
    expect((await createdOnce("widgets", request(null), CALLER, { name: "a" }, create)).status).toBe(201)
    expect((await createdOnce("widgets", request(null), CALLER, { name: "a" }, create)).status).toBe(201)
    expect(state.created).toBe(2)
  })

  it("answers 201 first and 200 with the stored body and Location on a replay", async () => {
    const { state, create } = counter()
    const key = Bun.randomUUIDv7()
    const first = await createdOnce("widgets", request(key), CALLER, { name: "a" }, create)
    expect(first.status).toBe(201)
    expect(first.headers.get("location")).toBe("/api/v1/widgets/w-1")
    const replay = await createdOnce("widgets", request(key), CALLER, { name: "a" }, create)
    expect(replay.status).toBe(200)
    expect(replay.headers.get("location")).toBe("/api/v1/widgets/w-1")
    expect(((await replay.json()) as { data: { id: string } }).data.id).toBe("w-1")
    expect(state.created).toBe(1)
  })

  it("refuses the same key with a different body as 409 idempotency_key_reused", async () => {
    const { create } = counter()
    const key = Bun.randomUUIDv7()
    await createdOnce("widgets", request(key), CALLER, { name: "a" }, create)
    await expect(createdOnce("widgets", request(key), CALLER, { name: "b" }, create)).rejects.toMatchObject({
      status: 409,
      code: "idempotency_key_reused",
    })
  })

  it("refuses a malformed key with 400 invalid_idempotency_key", async () => {
    const { create } = counter()
    await expect(createdOnce("widgets", request("bad key!"), CALLER, {}, create)).rejects.toMatchObject({
      status: 400,
      code: "invalid_idempotency_key",
    })
  })

  it("scopes keys to the route and the caller", async () => {
    const { state, create } = counter()
    const key = Bun.randomUUIDv7()
    await createdOnce("widgets", request(key), CALLER, { name: "a" }, create)
    await createdOnce("widgets", request(key), OTHER_CALLER, { name: "a" }, create)
    await createdOnce("gadgets", request(key), CALLER, { name: "a" }, create)
    expect(state.created).toBe(3)
  })

  it("keeps a one-time secret out of the stored replay but returns it on the first reply", async () => {
    const { create } = counter()
    const key = Bun.randomUUIDv7()
    const first = await createdOnce("widgets", request(key), CALLER, {}, create, { secretFields: ["token"] })
    expect(((await first.json()) as { data: { token?: string } }).data.token).toBe("one-time-secret")
    const replay = await createdOnce("widgets", request(key), CALLER, {}, create, { secretFields: ["token"] })
    expect(((await replay.json()) as { data: { token?: string } }).data.token).toBeUndefined()
  })

  it("passes a refusal through and lets the key be used again", async () => {
    const key = Bun.randomUUIDv7()
    const refused = await createdOnce("widgets", request(key), CALLER, {}, async () =>
      Response.json({ error: { code: "conflict" } }, { status: 409 }),
    )
    expect(refused.status).toBe(409)
    const { create } = counter()
    expect((await createdOnce("widgets", request(key), CALLER, {}, create)).status).toBe(201)
  })
})
