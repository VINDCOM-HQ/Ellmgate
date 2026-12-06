import { beforeEach, describe, expect, mock, test } from "bun:test"

const state = { databaseUp: true }
const warnings: Array<{ message: string; meta: unknown }> = []

mock.module("#db", () => ({
  db: () => ({
    execute: async () => {
      if (!state.databaseUp) throw new Error("connect ECONNREFUSED 10.0.0.5:5432 password authentication failed")
      return []
    },
  }),
}))

mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    warn: (message: string, meta: unknown) => warnings.push({ message, meta }),
    info: () => {},
    error: () => {},
    debug: () => {},
  },
}))

const { GET } = await import("./+server")

function call(): Promise<Response> {
  return GET({ request: new Request("https://console.example.test/ready") } as never) as Promise<Response>
}

describe("GET /ready", () => {
  beforeEach(() => {
    state.databaseUp = true
    warnings.length = 0
  })

  test("answers 200 when the database answers", async () => {
    const response = await call()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: "ok" })
    expect(response.headers.get("cache-control")).toBe("no-store")
  })

  test("answers 503 with Retry-After and names the failing dependency only", async () => {
    state.databaseUp = false
    const response = await call()
    expect(response.status).toBe(503)
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0)
    const text = await response.text()
    expect(JSON.parse(text)).toEqual({ status: "unavailable", dependency: "database" })
    expect(text).not.toContain("ECONNREFUSED")
    expect(text).not.toContain("5432")
    expect(warnings.length).toBe(1)
  })
})
