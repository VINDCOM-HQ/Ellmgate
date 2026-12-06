import { afterAll, afterEach, beforeEach, describe, expect, it, mock, setSystemTime } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { UserKeyDocuments } from "@vindcom/platform-core/enrollment/user-key-documents"
import { CredentialVersion } from "@vindcom/platform-core/auth/credential-version"
import * as actualFeedV2 from "#lib/server/enrollment/revocation-feed-v2.ts"

const SERVICE_TOKEN = "s".repeat(40)
const TENANT = "11111111-1111-4111-8111-111111111111"
const ENTRY = {
  enrollmentId: "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f",
  deviceKeyThumbprint: "AkXIZFzonb59ZmGwyKgi3H3BwMi6amevqdKQiLZhdtc",
  deviceIds: [],
  revokedAt: "2027-01-15T07:00:00.000Z",
}

const envState: { GATEWAY_TO_CONSOLE_TOKEN?: string } = { GATEWAY_TO_CONSOLE_TOKEN: SERVICE_TOKEN }
const signCalls: Array<Record<string, unknown>> = []

mock.module("#runtime-env", () => ({ env: () => envState }))
mock.module("#lib/server/integration-access-key.ts", () => ({
  resolveConfiguredIntegrationTenantId: async () => TENANT,
}))
const V2_ENTRIES: UserKeyDocuments.RevocationEntryV2[] = [
  { kind: "enrollment", ...ENTRY, makThumbprint: null },
  {
    kind: "user_key",
    enrollmentId: ENTRY.enrollmentId,
    userKeyId: "7a1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f",
    userKeyThumbprint: ENTRY.deviceKeyThumbprint,
    revokedAt: ENTRY.revokedAt,
  },
]
const v2Calls: Array<Record<string, unknown>> = []
mock.module("#lib/server/enrollment/revocation-feed-v2.ts", () => ({
  ...actualFeedV2,
  listRevocationsV2: async (input: Record<string, unknown>) => {
    v2Calls.push(input)
    return {
      entries: V2_ENTRIES,
      last: {
        floor: null,
        streams: {
          user_key: { fresh: { t: ENTRY.revokedAt, k: "user_key", id: "7a1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f" } },
        },
      },
    }
  },
}))
mock.module("#lib/server/enrollment/signing.ts", () => ({
  GATEWAY_REVOCATION_AUDIENCE: "gateway",
  signRevocation: async (input: Record<string, unknown>) => {
    signCalls.push(input)
    return "envelope.sig"
  },
}))

const pollRecords: number[] = []
mock.module("#lib/server/enrollment/gateway-feed-poll.ts", () => ({
  recordGatewayFeedPoll: async (nowMs: number) => {
    pollRecords.push(nowMs)
  },
}))

const pollers: Request[] = []
mock.module("#lib/server/enrollment/gateway-pollers.ts", () => ({
  recordGatewayPoller: async (request: Request) => {
    pollers.push(request)
  },
  pollerIdentity: (request: Request) => ({
    replica: "11111111-2222-4333-8444-555555555555",
    capabilities: (request.headers.get("x-ellmgate-gateway-capabilities") ?? "").split(",").filter(Boolean),
  }),
}))

const SINCE = JSON.parse(
  readFileSync(
    path.join(
      import.meta.dir,
      "../../../../../../../platform-core/test/fixtures/enrollment/user-key-revocation-feed-v2-since.json",
    ),
    "utf8",
  ),
) as {
  nowSeconds: number
  valid: Array<{ name: string; query: string }>
  invalid: Array<{ name: string; query: string }>
}

const { GET } = await import("./+server")

function call(
  query = "",
  authorization: string | null = `Bearer ${SERVICE_TOKEN}`,
  cookie?: string,
  capabilities?: string,
) {
  const headers = new Headers()
  if (authorization) headers.set("authorization", authorization)
  if (cookie) headers.set("cookie", cookie)
  if (capabilities) headers.set("x-ellmgate-gateway-capabilities", capabilities)
  const url = new URL(`https://console.example.com/internal/v1/gateway/enrollment-revocations${query}`)
  return GET({ request: new Request(url, { headers }), url } as never)
}

beforeEach(() => {
  envState.GATEWAY_TO_CONSOLE_TOKEN = SERVICE_TOKEN
  signCalls.length = 0
  v2Calls.length = 0
  pollRecords.length = 0
  pollers.length = 0
})

afterEach(() => setSystemTime())

afterAll(() => mock.restore())

describe("GET /internal/v1/gateway/enrollment-revocations", () => {
  it("returns a signed feed listing machine and user-key revocations", async () => {
    const res = await call()
    expect(res.status).toBe(200)
    expect(res.headers.get("cache-control")).toBe("no-store")
    expect(res.headers.get("x-ellmgate-config-signature")).toBe("envelope.sig")
    const feed = UserKeyDocuments.RevocationFeedV2.parse(await res.json())
    expect(feed.revocations).toEqual(V2_ENTRIES)
    expect(feed.pollIntervalSeconds).toBeLessThanOrEqual(60)
    expect(actualFeedV2.decodeFeedCursorV2(feed.nextCursor ?? "")?.streams.user_key?.fresh).toMatchObject({
      k: "user_key",
    })
    expect(signCalls[0]).toMatchObject({
      tenantId: TENANT,
      audience: "gateway",
      principal: "gateway",
      version: "revocation-v2",
    })
  })

  it("takes no version parameter", async () => {
    for (const version of ["1", "2"]) {
      expect((await call(`?v=${version}`)).status).toBe(400)
    }
    expect(v2Calls).toEqual([])
  })

  it("resumes from a cursor and refuses a forged cursor, unknown parameters and oversized pages", async () => {
    const cursor = actualFeedV2.encodeFeedCursorV2({
      floor: null,
      streams: { user_key: { fresh: { t: ENTRY.revokedAt, k: "user_key", id: ENTRY.enrollmentId } } },
    })
    expect((await call(`?cursor=${cursor}&limit=10`)).status).toBe(200)
    expect(v2Calls[0]).toMatchObject({ tenantId: TENANT, limit: 10 })
    expect((await call("?cursor=bm90LWpzb24")).status).toBe(400)
    const singlePosition = Buffer.from(
      JSON.stringify({ t: ENTRY.revokedAt, k: "user_key", id: ENTRY.enrollmentId }),
      "utf8",
    ).toString("base64url")
    expect((await call(`?cursor=${singlePosition}`)).status).toBe(400)
    expect((await call("?limit=5000")).status).toBe(400)
    expect(v2Calls).toHaveLength(1)
  })

  it("serves only the deployment tenant and refuses a caller-chosen tenant", async () => {
    expect((await call(`?tenantId=${"2".repeat(8)}-2222-4222-8222-222222222222`)).status).toBe(400)
    await call()
    expect(v2Calls.map((input) => input.tenantId)).toEqual([TENANT])
  })

  it("requires the gateway service token and ignores browser sessions", async () => {
    expect((await call("", null)).status).toBe(401)
    expect((await call("", "Bearer wrong")).status).toBe(401)
    expect((await call("", null, "__session=abc")).status).toBe(401)
    envState.GATEWAY_TO_CONSOLE_TOKEN = undefined
    expect((await call()).status).toBe(503)
    expect(v2Calls).toEqual([])
    expect(pollRecords).toEqual([])
  })

  it("echoes the request position in the signed body so a page cannot answer another request", async () => {
    const start = UserKeyDocuments.RevocationFeedV2.parse(await (await call()).json())
    expect(start.position).toEqual({ kind: "start" })
    const cursor = actualFeedV2.encodeFeedCursorV2({
      floor: null,
      streams: { user_key: { fresh: { t: ENTRY.revokedAt, k: "user_key", id: ENTRY.enrollmentId } } },
    })
    const next = UserKeyDocuments.RevocationFeedV2.parse(await (await call(`?cursor=${cursor}`)).json())
    expect(next.position).toEqual({ kind: "cursor", value: cursor })
  })

  it("lists bot host entries only for a gateway that declares the bot delegation capability", async () => {
    await call()
    await call("", `Bearer ${SERVICE_TOKEN}`, undefined, "device-assertion-v1")
    await call("", `Bearer ${SERVICE_TOKEN}`, undefined, `device-assertion-v1,${UserKeyDocuments.BOT_FEED_CAPABILITY}`)
    expect(v2Calls.map((input) => input.includeBot)).toEqual([false, false, true])
  })

  it("records every gateway poll", async () => {
    await call()
    expect(pollRecords).toHaveLength(1)
    expect(pollers).toHaveLength(1)
  })
})

describe("GET /internal/v1/gateway/enrollment-revocations?since=", () => {
  for (const testCase of SINCE.valid) {
    it(`accepts ${testCase.name}`, async () => {
      setSystemTime(new Date(SINCE.nowSeconds * 1000))
      const res = await call(`?${testCase.query}`)
      expect(res.status).toBe(200)
      expect(v2Calls).toHaveLength(1)
      expect(v2Calls[0]?.after).toBeNull()
      expect(v2Calls[0]?.since).toBeInstanceOf(Date)
      const body = UserKeyDocuments.RevocationFeedV2.parse(await res.json())
      expect(body.position?.kind).toBe("since")
    })
  }
  for (const testCase of SINCE.invalid) {
    it(`refuses ${testCase.name}`, async () => {
      setSystemTime(new Date(SINCE.nowSeconds * 1000))
      expect((await call(`?${testCase.query}`)).status).toBe(400)
      expect(v2Calls).toEqual([])
    })
  }

  it("resumes with the cursor of the since page", async () => {
    setSystemTime(new Date(SINCE.nowSeconds * 1000))
    const first = UserKeyDocuments.RevocationFeedV2.parse(await (await call(`?${SINCE.valid[0]?.query}`)).json())
    expect(first.nextCursor).not.toBeNull()
    expect((await call(`?cursor=${first.nextCursor}`)).status).toBe(200)
    expect(v2Calls[1]?.since).toBeUndefined()
  })
})
