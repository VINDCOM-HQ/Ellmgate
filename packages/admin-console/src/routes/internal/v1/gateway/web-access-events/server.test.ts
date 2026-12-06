import { beforeEach, describe, expect, mock, test } from "bun:test"
import { describeIngestIdempotency, freshIdempotencyKey } from "../../../../../../test/helpers/ingest-idempotency"

const SERVICE_TOKEN = "gateway-service-token-0123456789abcdef"
const TENANT_A = "11110000-0000-4000-8000-000000000001"
const TENANT_B = "22220000-0000-4000-8000-000000000002"

const transactionTenants: string[] = []
const operations: Array<{ tenant: string; op: "delete" | "insert"; rows?: Array<Record<string, unknown>> }> = []
const tenantResolveCalls: string[] = []

mock.module("#db", () => ({
  db: () => {
    throw new Error("the events endpoint must only write inside a tenant transaction")
  },
  withTenantDbTransaction: async (tenantId: string, run: (tx: unknown) => Promise<unknown>) => {
    transactionTenants.push(tenantId)
    return run({
      delete: () => ({
        where: async () => {
          operations.push({ tenant: tenantId, op: "delete" })
        },
      }),
      insert: () => ({
        values: async (rows: Array<Record<string, unknown>>) => {
          operations.push({ tenant: tenantId, op: "insert", rows })
        },
      }),
    })
  },
}))

mock.module("#runtime-env", () => ({
  env: () => ({ GATEWAY_TO_CONSOLE_TOKEN: SERVICE_TOKEN }),
}))

mock.module("#lib/server/gateway-tenant.ts", () => ({
  gatewayDeploymentTenantId: async () => {
    tenantResolveCalls.push("deployment")
    return TENANT_A
  },
}))

const { POST } = await import("./+server")

type PostEvent = Parameters<typeof POST>[0]

const authorised = `Bearer ${SERVICE_TOKEN}`

const searchEvent = {
  occurredAt: "2026-09-26T01:02:03.000Z",
  userSubject: "user-123",
  kind: "search",
  outcome: "allowed",
  host: "docs.example.com",
  category: "general",
  resultCount: 8,
  withheldCount: 2,
  clientReported: false,
}

function callPost(
  body: unknown,
  authorization?: string,
  key: string | null = freshIdempotencyKey(),
): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" }
  if (authorization) headers.authorization = authorization
  if (key !== null) headers["idempotency-key"] = key
  const request = new Request(`http://admin.test/internal/v1/gateway/web-access-events`, {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
  return Promise.resolve(POST({ request, params: {} } as unknown as PostEvent))
}

beforeEach(() => {
  transactionTenants.length = 0
  operations.length = 0
  tenantResolveCalls.length = 0
})

describe("POST /internal/v1/gateway/web-access-events", () => {
  test("rejects a request without the gateway service token", async () => {
    const response = await callPost({ events: [searchEvent] })
    expect(response.status).toBe(401)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(transactionTenants).toEqual([])
  })

  test("rejects a request with the wrong service token", async () => {
    const response = await callPost({ events: [searchEvent] }, "Bearer not-the-token")
    expect(response.status).toBe(401)
    expect(transactionTenants).toEqual([])
  })

  test("rejects a user bearer token presented as the service token", async () => {
    const response = await callPost({ events: [searchEvent] }, "Bearer eyJhbGciOiJSUzI1NiJ9.e30.x")
    expect(response.status).toBe(401)
  })

  test("accepts a batch and answers 202 with the number accepted", async () => {
    const response = await callPost(
      { events: [searchEvent, { ...searchEvent, kind: "fetch", outcome: "would_block", detail: "policy" }] },
      authorised,
    )
    expect(response.status).toBe(202)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({ data: { accepted: 2, rejected: [] } })
    expect(tenantResolveCalls).toEqual(["deployment"])
    expect(transactionTenants).toEqual([TENANT_A])
  })

  test("stores every event under the deployment tenant, never another", async () => {
    await callPost({ events: [searchEvent] }, authorised)
    const insert = operations.find((operation) => operation.op === "insert")
    expect(insert?.tenant).toBe(TENANT_A)
    expect(insert?.rows?.map((row) => row.tenantId)).toEqual([TENANT_A])
    expect(transactionTenants).not.toContain(TENANT_B)
  })

  test("purges that tenant's expired events in the same transaction as the insert", async () => {
    await callPost({ events: [searchEvent] }, authorised)
    expect(operations.map((operation) => `${operation.tenant}:${operation.op}`)).toEqual([
      `${TENANT_A}:delete`,
      `${TENANT_A}:insert`,
    ])
    expect(transactionTenants).toEqual([TENANT_A])
  })

  test("stores a recorded search query as sent", async () => {
    await callPost({ events: [{ ...searchEvent, query: "rust async runtime" }] }, authorised)
    const insert = operations.find((operation) => operation.op === "insert")
    expect(insert?.rows?.[0]?.query).toBe("rust async runtime")
  })

  test("refuses a full URL in place of a hostname without storing it", async () => {
    const response = await callPost(
      { events: [{ ...searchEvent, host: "https://docs.example.com/private?token=abc" }] },
      authorised,
    )
    expect(response.status).toBe(202)
    const body = (await response.json()).data
    expect(body.accepted).toBe(0)
    expect(body.rejected.map((entry: { index: number }) => entry.index)).toEqual([0])
    expect(JSON.stringify(body)).not.toContain("token=abc")
    expect(transactionTenants).toEqual([])
  })

  test("stores an unrecognised host block without its host", async () => {
    const response = await callPost(
      {
        events: [
          { ...searchEvent, kind: "fetch", outcome: "blocked", host: "a..b.example", detail: "unrecognised_host" },
          {
            ...searchEvent,
            kind: "shell_egress",
            outcome: "blocked",
            host: "a..b.example",
            detail: "unrecognised_host",
            clientReported: true,
          },
        ],
      },
      authorised,
    )
    expect(response.status).toBe(202)
    const body = (await response.json()).data
    expect(body.accepted).toBe(2)
    expect(body.rejected).toEqual([])
    const insert = operations.find((operation) => operation.op === "insert")
    expect(insert?.rows?.map((row) => row.host)).toEqual([null, null])
    expect(insert?.rows?.map((row) => row.detail)).toEqual(["unrecognised_host", "unrecognised_host"])
    expect(insert?.rows?.map((row) => row.clientReported)).toEqual([false, true])
    expect(insert?.rows?.map((row) => row.outcome)).toEqual(["blocked", "blocked"])
  })

  test("stores the valid events of a batch even when others in it are invalid", async () => {
    const response = await callPost(
      {
        events: [
          { ...searchEvent, userSubject: "user-a", outcome: "blocked", kind: "fetch", host: "blocked.example.com" },
          { ...searchEvent, host: "example.com:8443" },
          { ...searchEvent, userSubject: "user-b", kind: "fetch", outcome: "would_block", host: "[::1]" },
          { ...searchEvent, userSubject: "user-c", host: "svc_internal.example.com" },
          { ...searchEvent, url: "https://docs.example.com/" },
        ],
      },
      authorised,
    )
    expect(response.status).toBe(202)
    const body = (await response.json()).data
    expect(body.accepted).toBe(3)
    expect(body.rejected.map((entry: { index: number }) => entry.index)).toEqual([1, 4])
    const insert = operations.find((operation) => operation.op === "insert")
    expect(insert?.rows?.map((row) => row.userSubject)).toEqual(["user-a", "user-b", "user-c"])
    expect(insert?.rows?.map((row) => row.host)).toEqual(["blocked.example.com", "::1", "svc_internal.example.com"])
  })

  test("rejects 101 events in one request", async () => {
    const response = await callPost({ events: Array.from({ length: 101 }, () => searchEvent) }, authorised)
    expect(response.status).toBe(400)
    expect(transactionTenants).toEqual([])
  })

  test("rejects an empty batch", async () => {
    const response = await callPost({ events: [] }, authorised)
    expect(response.status).toBe(400)
  })

  test("refuses an event with an unknown field and keeps the rest", async () => {
    const response = await callPost(
      { events: [{ ...searchEvent, url: "https://docs.example.com/" }, searchEvent] },
      authorised,
    )
    expect(response.status).toBe(202)
    expect((await response.json()).data.accepted).toBe(1)
  })

  test("rejects a body whose events field is not a list", async () => {
    const response = await callPost({ events: searchEvent }, authorised)
    expect(response.status).toBe(400)
    expect(transactionTenants).toEqual([])
  })

  test("rejects a tenant identifier in the body so the server is the only source of the tenant", async () => {
    const response = await callPost({ events: [searchEvent], tenantId: TENANT_B }, authorised)
    expect(response.status).toBe(400)
    expect(transactionTenants).toEqual([])
  })

  test("refuses a query longer than 500 characters", async () => {
    const response = await callPost({ events: [{ ...searchEvent, query: "q".repeat(501) }] }, authorised)
    expect(response.status).toBe(202)
    const body = (await response.json()).data
    expect(body.accepted).toBe(0)
    expect(body.rejected[0]).not.toHaveProperty("reason")
    expect(body.rejected[0].issues.map((issue: { path: string }) => issue.path)).toEqual(["query"])
  })

  test("rejects a body that is not JSON", async () => {
    const response = await callPost("not json", authorised)
    expect(response.status).toBe(400)
  })

  describeIngestIdempotency(
    "POST /internal/v1/gateway/web-access-events",
    (key) => callPost({ events: [searchEvent] }, authorised, key),
    (key) => callPost({ events: [{ ...searchEvent, resultCount: 99 }] }, authorised, key),
  )
})
