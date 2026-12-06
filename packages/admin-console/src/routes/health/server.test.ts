import { describe, expect, mock, test } from "bun:test"

const touched: string[] = []

mock.module("#db", () => ({
  db: () => {
    touched.push("database")
    throw new Error("database must not be probed by liveness")
  },
}))

mock.module("#lib/server/redis.ts", () => ({
  isRedisAvailable: () => {
    touched.push("redis")
    return false
  },
  getCommandClient: async () => null,
}))

const { GET } = await import("./+server")

function request(headers: Record<string, string> = {}): Request {
  return new Request("https://console.example.test/health", { headers })
}

describe("GET /health", () => {
  test("answers 200 with only the liveness status", async () => {
    const response = await GET({ request: request() } as never)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: "ok" })
    expect(response.headers.get("cache-control")).toBe("no-store")
  })

  test("a presented bearer or session cookie unlocks no extra detail", async () => {
    const response = await GET({
      request: request({ authorization: "Bearer anything-at-all", cookie: "__session=abc" }),
    } as never)
    expect(await response.json()).toEqual({ status: "ok" })
  })

  test("never probes a dependency, so it stays 200 while they are down", async () => {
    touched.length = 0
    const response = await GET({ request: request() } as never)
    expect(response.status).toBe(200)
    expect(touched).toEqual([])
  })
})
