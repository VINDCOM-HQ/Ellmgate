import { describe, expect, it } from "bun:test"
import { ModelsReply, readMarketData } from "./market-intelligence-client"

type Call = { url: string; method: string; body: string | null }

function notLoaded(): Response {
  return Response.json(
    {
      error: {
        code: "market_intelligence_not_loaded",
        message: "This market data has not been loaded yet. An administrator can refresh it.",
        status: 503,
      },
    },
    { status: 503, headers: { "retry-after": "60" } },
  )
}

function fetcherOf(replies: Response[]) {
  const calls: Call[] = []
  const fetcher = async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : null })
    const reply = replies.shift()
    if (!reply) throw new Error("no reply queued")
    return reply
  }
  return { calls, fetcher }
}

const MODELS = { data: { models: [{ slug: "a" }], fetchedAt: "2026-11-18T01:00:00.000Z", stale: false } }

describe("readMarketData", () => {
  it("parses the stored reply with its schema", async () => {
    const { calls, fetcher } = fetcherOf([Response.json(MODELS)])
    const read = await readMarketData("/m", ModelsReply, { dataset: "models" }, fetcher)
    expect(read).toEqual({ ok: true, data: { models: [{ slug: "a" }], fetchedAt: "2026-11-18T01:00:00.000Z" } })
    expect(calls).toHaveLength(1)
  })

  it("asks for a refresh once when the data was never loaded, then reads again", async () => {
    const { calls, fetcher } = fetcherOf([notLoaded(), Response.json({ data: {} }), Response.json(MODELS)])
    const read = await readMarketData("/m", ModelsReply, { dataset: "models" }, fetcher)
    expect(read.ok).toBe(true)
    expect(calls.map((call) => call.method)).toEqual(["GET", "POST", "GET"])
    expect(JSON.parse(calls[1]?.body ?? "null")).toEqual({ dataset: "models" })
  })

  it("keeps the not-loaded refusal when the caller may not refresh", async () => {
    const forbidden = Response.json({ error: { code: "forbidden", message: "No", status: 403 } }, { status: 403 })
    const { calls, fetcher } = fetcherOf([notLoaded(), forbidden])
    const read = await readMarketData("/m", ModelsReply, { dataset: "models" }, fetcher)
    expect(read.ok).toBe(false)
    expect(JSON.stringify(read)).toContain("market_intelligence_not_loaded")
    expect(calls).toHaveLength(2)
  })

  it("treats a reply that fails the schema as invalid", async () => {
    const { fetcher } = fetcherOf([Response.json({ data: { models: "nope" } })])
    expect((await readMarketData("/m", ModelsReply, null, fetcher)).ok).toBe(false)
  })

  it("never refreshes for another refusal", async () => {
    const other = Response.json(
      { error: { code: "market_intelligence_disabled", message: "Off", status: 503 } },
      { status: 503 },
    )
    const { calls, fetcher } = fetcherOf([other])
    expect((await readMarketData("/m", ModelsReply, { dataset: "models" }, fetcher)).ok).toBe(false)
    expect(calls).toHaveLength(1)
  })
})
