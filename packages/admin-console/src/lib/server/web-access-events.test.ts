import { describe, expect, test } from "bun:test"
import {
  WebAccessActivityQuery,
  WebAccessEventBatch,
  WebAccessEventInput,
  codePointLength,
  insertWebAccessEventsWithRetention,
  partitionWebAccessEvents,
  retentionCutoff,
  type WebAccessEventWriter,
} from "./web-access-events"

const validEvent = {
  occurredAt: "2026-09-26T01:02:03.000Z",
  userSubject: "user-123",
  kind: "search",
  outcome: "allowed",
  host: "docs.example.com",
  category: "general",
  resultCount: 8,
  withheldCount: 1,
  detail: "policy",
  clientReported: false,
}

describe("web access event validation", () => {
  test("accepts a complete event", () => {
    expect(WebAccessEventInput.safeParse(validEvent).success).toBe(true)
  })

  test.each([
    { detail: "category", categoryId: "adult", clientReported: false },
    { detail: "threat_feed", clientReported: false },
    { clientReported: true },
    { detail: "policy", clientReported: true },
    { detail: "categories_unavailable", clientReported: true },
    { detail: "category", categoryId: "professional-networking", clientReported: true },
    { detail: "unrecognised_host", clientReported: false },
  ])("accepts the enforcement detail %p", (fields) => {
    const { detail: _detail, ...rest } = validEvent
    expect(WebAccessEventInput.safeParse({ ...rest, outcome: "blocked", ...fields }).success).toBe(true)
  })

  test.each([
    { detail: "category:adult" },
    { detail: "client_reported" },
    { detail: "client_reported:policy" },
    { detail: "something_new" },
    { detail: "category" },
    { detail: "policy", categoryId: "adult" },
    { detail: "category", categoryId: "Adult" },
    { detail: "category", categoryId: "a".repeat(41) },
  ])("rejects the detail %p outside the closed vocabulary", (fields) => {
    expect(WebAccessEventInput.safeParse({ ...validEvent, outcome: "blocked", ...fields }).success).toBe(false)
  })

  test("requires the client-reported flag", () => {
    const { clientReported: _clientReported, ...rest } = validEvent
    expect(WebAccessEventInput.safeParse(rest).success).toBe(false)
  })

  test("accepts an event with only the required fields", () => {
    const minimal = {
      occurredAt: validEvent.occurredAt,
      userSubject: "u",
      kind: "fetch",
      outcome: "blocked",
      clientReported: false,
    }
    expect(WebAccessEventInput.safeParse(minimal).success).toBe(true)
  })

  test("lowercases the host", () => {
    const parsed = WebAccessEventInput.parse({ ...validEvent, host: "Docs.Example.COM" })
    expect(parsed.host).toBe("docs.example.com")
  })

  test("accepts an IPv4 or IPv6 literal host", () => {
    expect(WebAccessEventInput.safeParse({ ...validEvent, host: "10.0.0.5" }).success).toBe(true)
    expect(WebAccessEventInput.safeParse({ ...validEvent, host: "2001:db8::1" }).success).toBe(true)
  })

  test.each([
    ["[::1]", "::1"],
    ["[2001:DB8::1]", "2001:db8::1"],
  ])("stores the bracketed IPv6 host %p without its brackets", (host, stored) => {
    expect(WebAccessEventInput.parse({ ...validEvent, host }).host).toBe(stored)
  })

  test("accepts a DNS name with an underscore, as real service hosts use", () => {
    expect(WebAccessEventInput.parse({ ...validEvent, host: "a_b.example.com" }).host).toBe("a_b.example.com")
    expect(WebAccessEventInput.safeParse({ ...validEvent, host: "a_b" }).success).toBe(true)
  })

  test.each(["-leading.example.com", "trailing-.example.com", "a.-b-.example", "_dmarc.example.com", "evil_.example"])(
    "records %p because edge hyphens and underscores are the bypass attempts that get blocked",
    (host) => {
      expect(WebAccessEventInput.parse({ ...validEvent, host }).host).toBe(host)
    },
  )

  test.each([
    "https://example.com/path?email=someone@example.com",
    "example.com/path",
    "example.com:8443",
    "abc.de:80",
    "[2001:db8::1]:443",
    "[example.com]",
    "[::1",
    "user@example.com",
    "exa mple.com",
    "example.com?q=1",
    "example.com#frag",
    "evil\\host",
    "evil\u0000.example",
    "-evil.example:443",
    "http://-evil.example",
    "user@-evil.example",
    "",
    "   ",
  ])("rejects %p as a host because a URL or an empty value is never stored", (host) => {
    expect(WebAccessEventInput.safeParse({ ...validEvent, host }).success).toBe(false)
  })

  test.each([
    "a..example.com",
    "a..b.example",
    ".example.com",
    `${"a".repeat(64)}.example.com`,
    "*.example",
    "münchen.example",
    `${"a.".repeat(127)}a`,
  ])("keeps the event but drops %p because it cannot be stored as a hostname", (host) => {
    const parsed = WebAccessEventInput.safeParse({
      ...validEvent,
      outcome: "blocked",
      host,
      detail: "unrecognised_host",
    })
    expect(parsed.success).toBe(true)
    expect(parsed.data?.host).toBeUndefined()
    expect(parsed.data?.detail).toBe("unrecognised_host")
    expect(parsed.data?.outcome).toBe("blocked")
  })

  test("strips a trailing dot so the console and gateway store the same host", () => {
    expect(WebAccessEventInput.parse({ ...validEvent, host: "Docs.Example.com." }).host).toBe("docs.example.com")
  })

  test("rejects an unknown field", () => {
    expect(WebAccessEventInput.safeParse({ ...validEvent, url: "https://example.com/" }).success).toBe(false)
  })

  test("rejects a tenant identifier smuggled into an event", () => {
    expect(WebAccessEventInput.safeParse({ ...validEvent, tenantId: "someone-else" }).success).toBe(false)
  })

  test("accepts a search query up to 500 characters and refuses a longer one", () => {
    expect(WebAccessEventInput.safeParse({ ...validEvent, query: "q".repeat(500) }).success).toBe(true)
    expect(WebAccessEventInput.safeParse({ ...validEvent, query: "q".repeat(501) }).success).toBe(false)
  })

  test("accepts a query only as a string", () => {
    expect(WebAccessEventInput.safeParse({ ...validEvent, query: ["a"] }).success).toBe(false)
    expect(WebAccessEventInput.safeParse({ ...validEvent, query: { text: "a" } }).success).toBe(false)
  })

  test("counts query length in characters, as the gateway and database do, not UTF-16 units", () => {
    const emoji = "\u{1F50D}"
    expect(emoji.length).toBe(2)
    expect(codePointLength(emoji)).toBe(1)
    expect(WebAccessEventInput.safeParse({ ...validEvent, query: emoji.repeat(500) }).success).toBe(true)
    expect(WebAccessEventInput.safeParse({ ...validEvent, query: emoji.repeat(501) }).success).toBe(false)
  })

  test("rejects unknown kinds, outcomes and categories", () => {
    expect(WebAccessEventInput.safeParse({ ...validEvent, kind: "download" }).success).toBe(false)
    expect(WebAccessEventInput.safeParse({ ...validEvent, outcome: "maybe" }).success).toBe(false)
    expect(WebAccessEventInput.safeParse({ ...validEvent, category: "images" }).success).toBe(false)
  })

  test("rejects negative or fractional counts", () => {
    expect(WebAccessEventInput.safeParse({ ...validEvent, resultCount: -1 }).success).toBe(false)
    expect(WebAccessEventInput.safeParse({ ...validEvent, withheldCount: 1.5 }).success).toBe(false)
  })

  test("rejects a timestamp that is not ISO-8601", () => {
    expect(WebAccessEventInput.safeParse({ ...validEvent, occurredAt: "yesterday" }).success).toBe(false)
  })

  test("accepts between 1 and 100 events in a batch", () => {
    expect(WebAccessEventBatch.safeParse({ events: [validEvent] }).success).toBe(true)
    expect(WebAccessEventBatch.safeParse({ events: Array.from({ length: 100 }, () => validEvent) }).success).toBe(true)
  })

  test("rejects an empty batch and a batch of 101 events", () => {
    expect(WebAccessEventBatch.safeParse({ events: [] }).success).toBe(false)
    expect(WebAccessEventBatch.safeParse({ events: Array.from({ length: 101 }, () => validEvent) }).success).toBe(false)
  })

  test("rejects an unknown field on the batch", () => {
    expect(WebAccessEventBatch.safeParse({ events: [validEvent], tenantId: "x" }).success).toBe(false)
  })

  test("accepts a batch whose individual events are invalid, so they are judged one by one", () => {
    expect(WebAccessEventBatch.safeParse({ events: [validEvent, { host: "example.com:8443" }] }).success).toBe(true)
  })
})

describe("web access event partitioning", () => {
  test("keeps every valid event and names each invalid one by index", () => {
    const { accepted, rejected } = partitionWebAccessEvents([
      validEvent,
      { ...validEvent, host: "example.com:8443" },
      { ...validEvent, userSubject: "user-456", outcome: "blocked" },
      { ...validEvent, kind: "download" },
    ])
    expect(accepted.map((event) => event.userSubject)).toEqual(["user-123", "user-456"])
    expect(rejected.map((entry) => entry.index)).toEqual([1, 3])
    expect(rejected[0]?.issues.map((issue) => issue.path)).toEqual(["host"])
    expect(rejected[1]?.issues.map((issue) => issue.path)).toContain("kind")
  })

  test("never echoes the rejected value in the reason", () => {
    const { rejected } = partitionWebAccessEvents([
      { ...validEvent, host: "https://docs.example.com/private?token=secret-value" },
    ])
    expect(JSON.stringify(rejected[0]?.issues)).not.toContain("secret-value")
  })

  test("rejects a non-object entry without affecting the rest", () => {
    const { accepted, rejected } = partitionWebAccessEvents(["not an event", null, validEvent])
    expect(accepted).toHaveLength(1)
    expect(rejected.map((entry) => entry.index)).toEqual([0, 1])
  })

  test("keeps rejection issues few and short", () => {
    const { rejected } = partitionWebAccessEvents([
      Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`unexpected_field_${index}`, index])),
    ])
    const issues = rejected[0]?.issues ?? []
    expect(issues.length).toBeGreaterThan(0)
    expect(issues.length).toBeLessThanOrEqual(20)
    for (const issue of issues) {
      expect(codePointLength(issue.message)).toBeLessThanOrEqual(200)
      expect(codePointLength(issue.path)).toBeLessThanOrEqual(200)
    }
  })

  test("names each rejection by its issues, never by a free-text reason", () => {
    const { rejected } = partitionWebAccessEvents([{ ...validEvent, host: "example.com:8443" }])
    expect(rejected[0]).not.toHaveProperty("reason")
  })
})

describe("gateway event contract", () => {
  const gatewaySerialisedEvents = [
    {
      occurredAt: "2026-09-26T04:05:06.789Z",
      userSubject: "00000000-0000-4000-8000-00000000abcd",
      clientReported: false,
      kind: "search",
      outcome: "would_block",
      category: "news",
      resultCount: 6,
      withheldCount: 2,
      detail: "policy",
    },
    {
      occurredAt: "2026-09-26T04:05:06.789Z",
      userSubject: "00000000-0000-4000-8000-00000000abcd",
      clientReported: false,
      kind: "fetch",
      outcome: "blocked",
      host: "blocked.example.com",
      detail: "policy",
    },
    {
      occurredAt: "2026-09-26T04:05:06.789Z",
      userSubject: "00000000-0000-4000-8000-00000000abcd",
      kind: "shell_egress",
      outcome: "would_block",
      host: "[::1]",
      clientReported: true,
    },
    {
      occurredAt: "2026-09-26T04:05:06.789Z",
      userSubject: "00000000-0000-4000-8000-00000000abcd",
      clientReported: false,
      kind: "mcp",
      outcome: "error",
      host: "svc_internal.example.com",
      detail: "index_unavailable",
    },
    {
      occurredAt: "2026-09-26T04:05:06.789Z",
      userSubject: "00000000-0000-4000-8000-00000000abcd",
      clientReported: false,
      kind: "search",
      outcome: "allowed",
      query: "rust async runtime",
      category: "it",
      resultCount: 8,
      withheldCount: 0,
    },
  ]

  test("accepts every event shape the gateway serialises", () => {
    const body = JSON.parse(JSON.stringify({ events: gatewaySerialisedEvents }))
    const batch = WebAccessEventBatch.parse(body)
    const { accepted, rejected } = partitionWebAccessEvents(batch.events)
    expect(rejected).toEqual([])
    expect(accepted).toHaveLength(gatewaySerialisedEvents.length)
    expect(accepted[2]?.host).toBe("::1")
  })
})

describe("web access event retention", () => {
  test("keeps 90 days of events", () => {
    const now = new Date("2026-09-26T00:00:00.000Z")
    expect(retentionCutoff(now).toISOString()).toBe("2026-06-28T00:00:00.000Z")
  })

  test("purges old rows before inserting the new batch, all under the calling tenant", async () => {
    const calls: string[] = []
    const inserted: unknown[] = []
    const writer = {
      delete: () => ({
        where: async () => {
          calls.push("delete")
        },
      }),
      insert: () => ({
        values: async (rows: unknown) => {
          calls.push("insert")
          inserted.push(rows)
        },
      }),
    } as unknown as WebAccessEventWriter

    const tenantId = "a0000000-0000-4000-8000-000000000001"
    const accepted = await insertWebAccessEventsWithRetention(
      writer,
      tenantId,
      [WebAccessEventInput.parse(validEvent), WebAccessEventInput.parse({ ...validEvent, kind: "fetch" })],
      new Date("2026-09-26T00:00:00.000Z"),
    )

    expect(accepted).toBe(2)
    expect(calls).toEqual(["delete", "insert"])
    const [rows] = inserted as Array<Array<Record<string, unknown>>>
    expect(rows?.map((row) => row.tenantId)).toEqual([tenantId, tenantId])
    expect(rows?.[0]).toMatchObject({
      userSubject: "user-123",
      kind: "search",
      outcome: "allowed",
      host: "docs.example.com",
      query: null,
      resultCount: 8,
      withheldCount: 1,
    })
    expect(rows?.[0]?.occurredAt).toEqual(new Date(validEvent.occurredAt))
  })
})

describe("web access activity query", () => {
  test("defaults to the newest page of 25", () => {
    expect(WebAccessActivityQuery.parse({})).toEqual({ limit: 25 })
  })

  test("reads the cursor, limit and filters from the query string", () => {
    expect(WebAccessActivityQuery.parse({ cursor: "abc", limit: "50", kind: "fetch", outcome: "would_block" })).toEqual(
      {
        cursor: "abc",
        limit: 50,
        kind: "fetch",
        outcome: "would_block",
      },
    )
  })

  test.each([
    { limit: "0" },
    { limit: "101" },
    { limit: "abc" },
    { page: "2" },
    { pageSize: "10" },
    { kind: "download" },
    { tenantId: "other" },
  ])("rejects %p", (query) => {
    expect(WebAccessActivityQuery.safeParse(query).success).toBe(false)
  })
})
