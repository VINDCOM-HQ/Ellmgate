import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test"
import { useUnlimitedEdition } from "#lib/server/edition-limit.test-support.ts"

useUnlimitedEdition()

const TENANT = "11110000-0000-4000-8000-000000000001"
const POLICY_ID = "11110000-0000-4000-8000-0000000000c1"
const UNSUPPORTED = "lookahead/lookbehind and backreferences are not supported; rewrite the rule without them"

type Row = Record<string, unknown>

let stored: Row | null = null
const writes: Row[] = []

function fakeDb() {
  return {
    insert: () => ({
      values: (values: Row) => ({
        returning: async () => {
          writes.push(values)
          return [{ id: POLICY_ID, ...values }]
        },
      }),
    }),
    update: () => ({
      set: (values: Row) => ({
        where: () => ({
          returning: async () => {
            writes.push(values)
            return stored ? [{ ...stored, ...values }] : []
          },
        }),
      }),
    }),
    select: () => ({
      from: () => ({
        where: () =>
          Object.assign(Promise.resolve([]), {
            limit: async () => (stored ? [stored] : []),
          }),
      }),
    }),
  }
}

mock.module("#db", () => ({
  db: fakeDb,
  withTenantDbTransaction: async <T>(_tenantId: string, run: (tx: ReturnType<typeof fakeDb>) => Promise<T>) =>
    run(fakeDb()),
}))
mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => ({ tenantId: TENANT, role: "admin" }),
  requireRole: async () => ({ tenantId: TENANT, role: "admin" }),
}))
mock.module("#lib/server/audit.ts", () => ({ auditLog: async () => undefined }))
mock.module("#lib/server/config-publisher.ts", () => ({
  ConfigPublisher: { publishConfigChanged: () => undefined },
}))

const collection = await import("./+server")
const single = await import("./[id]/+server")

function request(method: string, body: unknown): Request {
  return new Request("https://console.example.internal/api/v1/policies", {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
}

async function create(body: Row) {
  const response = await collection.POST({ request: request("POST", body) } as never)
  return { response, payload: await response.json() }
}

async function update(body: Row) {
  const response = await single.PATCH({ request: request("PATCH", body), params: { id: POLICY_ID } } as never)
  return { response, payload: await response.json() }
}

function contentFilter(rules: Row[]): Row {
  return { name: "Exfiltration", type: "content_filter", rules }
}

beforeEach(() => {
  writes.length = 0
  stored = {
    id: POLICY_ID,
    tenantId: TENANT,
    name: "Exfiltration",
    type: "content_filter",
    rules: [{ pattern: "exfiltrate", reason: "blocked" }],
    roleIds: [],
    priority: 0,
    enabled: true,
  }
})

describe("creating a content-filter policy", () => {
  test.each([["secret(?=s)"], ["(?<!top )secret"], [String.raw`(\w+) \1`]])(
    "refuses %s with a 400 naming the unsupported feature and stores nothing",
    async (pattern) => {
      const { response, payload } = await create(contentFilter([{ pattern, reason: "blocked" }]))

      expect(response.status).toBe(400)
      expect(payload.error.details.issues[0].message).toBe(`Rule 1: ${UNSUPPORTED}`)
      expect(writes).toEqual([])
    },
  )

  test("refuses a malformed pattern", async () => {
    const { response, payload } = await create(contentFilter([{ pattern: "[" }]))

    expect(response.status).toBe(400)
    expect(payload.error.details.issues[0].message).toContain("Rule 1: the pattern is not a valid regular expression")
    expect(writes).toEqual([])
  })

  test("accepts a pattern RE2 can compile", async () => {
    const { response } = await create(contentFilter([{ pattern: "exfiltrate", reason: "blocked" }]))

    expect(response.status).toBe(201)
    expect(writes).toHaveLength(1)
  })

  test("leaves other policy types' glob patterns alone", async () => {
    const { response } = await create({
      name: "Tools",
      type: "tool",
      rules: [{ permission: "bash", pattern: "(?=x", action: "deny" }],
    })

    expect(response.status).toBe(201)
  })
})

describe("the policy type is a closed set", () => {
  test.each([["content-filter"], ["firewall"], [""]])(
    "refuses the unknown type %p with 400 and stores nothing",
    async (type) => {
      const { response, payload } = await create({ name: "Unknown", type, rules: [] })

      expect(response.status).toBe(400)
      expect(payload.error.code).toBe("invalid_request")
      expect(writes).toEqual([])
    },
  )

  test("refuses changing a policy to an unknown type", async () => {
    const { response } = await update({ type: "content-filter" })

    expect(response.status).toBe(400)
    expect(writes).toEqual([])
  })
})

describe("updating a content-filter policy", () => {
  test("refuses new rules that use lookaround", async () => {
    const { response, payload } = await update({ rules: [{ pattern: "a(?!b)" }] })

    expect(response.status).toBe(400)
    expect(payload.error.details.issues[0].message).toBe(`Rule 1: ${UNSUPPORTED}`)
    expect(writes).toEqual([])
  })

  test("refuses changing a policy to content-filter when its stored rules cannot compile", async () => {
    stored = { ...stored, type: "custom", rules: [{ pattern: String.raw`(a)\1` }] }

    const { response, payload } = await update({ type: "content_filter" })

    expect(response.status).toBe(400)
    expect(payload.error.details.issues[0].message).toBe(`Rule 1: ${UNSUPPORTED}`)
    expect(writes).toEqual([])
  })

  test("accepts compilable rules", async () => {
    const { response } = await update({ rules: [{ pattern: "exfiltrate|leak", reason: "blocked" }] })

    expect(response.status).toBe(200)
    expect(writes).toHaveLength(1)
  })

  test("still allows toggling a policy without re-checking its rules", async () => {
    stored = { ...stored, rules: [{ pattern: "legacy(?=x)" }] }

    const { response } = await update({ enabled: false })

    expect(response.status).toBe(200)
  })

  test("a toggle writes only the enabled flag and keeps the stored rules, roles and priority", async () => {
    const { response } = await update({ enabled: false })

    expect(response.status).toBe(200)
    expect(writes).toEqual([{ enabled: false }])
  })

  test("refuses an update with no fields", async () => {
    const { response, payload } = await update({})

    expect(response.status).toBe(400)
    expect(payload.error.details.issues[0].message).toBe("No policy fields to update")
    expect(writes).toEqual([])
  })

  test("returns 404 when the tenant-scoped lookup finds no policy", async () => {
    stored = null

    const { response } = await update({ rules: [{ pattern: "exfiltrate" }] })

    expect(response.status).toBe(404)
  })
})

afterAll(() => {
  mock.restore()
})

describe("creating a policy honours Idempotency-Key", () => {
  function keyed(body: Row, key: string): Request {
    return new Request("https://console.example.internal/api/v1/policies", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": key },
      body: JSON.stringify(body),
    })
  }

  test("a replay answers 200 with the first record and writes nothing more", async () => {
    const { createMemoryDedupeStore, useDedupeStore } = await import("#lib/server/operational-log-idempotency.ts")
    useDedupeStore(createMemoryDedupeStore())
    const key = Bun.randomUUIDv7()
    const body = { name: "Tools", type: "tool", rules: [] }
    const first = await collection.POST({ request: keyed(body, key) } as never)
    expect(first.status).toBe(201)
    const replay = await collection.POST({ request: keyed(body, key) } as never)
    expect(replay.status).toBe(200)
    expect(replay.headers.get("location")).toBe(first.headers.get("location"))
    expect(writes).toHaveLength(1)
    const reused = await collection.POST({ request: keyed({ ...body, name: "Other" }, key) } as never)
    expect(reused.status).toBe(409)
    expect(((await reused.json()) as { error: { code: string } }).error.code).toBe("idempotency_key_reused")
    const malformed = await collection.POST({ request: keyed(body, "not a key") } as never)
    expect(malformed.status).toBe(400)
  })
})
