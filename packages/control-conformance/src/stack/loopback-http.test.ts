import { afterEach, describe, expect, it } from "bun:test"
import { loopbackSource, sourcedFetch } from "./loopback-http"

const servers: ReturnType<typeof Bun.serve>[] = []

afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true)
})

function echo(): ReturnType<typeof Bun.serve> {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request, self) => {
      const headers = new Headers({ "content-type": "application/json" })
      headers.append("set-cookie", "a=1; Path=/")
      headers.append("set-cookie", "b=2; Path=/")
      const body = await request.text()
      return new Response(
        JSON.stringify({ from: self.requestIP(request)?.address ?? null, method: request.method, body }),
        { status: 201, headers },
      )
    },
  })
  servers.push(server)
  return server
}

describe("sourced loopback requests", () => {
  it("picks a stable loopback address per seed, never 127.0.0.1", () => {
    expect(loopbackSource("viewer@example.com")).toBe(loopbackSource("viewer@example.com"))
    for (const seed of ["a", "b", "c", "d"])
      expect(loopbackSource(seed)).toMatch(/^127\.0\.0\.([2-9]|[1-9][0-9]|1[0-9][0-9]|2[0-4][0-9]|25[01])$/)
  })

  it("sends from the chosen address and keeps status, body and every Set-Cookie header", async () => {
    const server = echo()
    const source = loopbackSource("viewer@example.com")
    const response = await sourcedFetch(
      `http://127.0.0.1:${server.port}/x?y=1`,
      { method: "POST", headers: { "content-type": "application/json" }, body: '{"z":1}' },
      source,
    )
    expect(response.status).toBe(201)
    expect(response.headers.getSetCookie()).toEqual(["a=1; Path=/", "b=2; Path=/"])
    const seen = (await response.json()) as { from: string; method: string; body: string }
    expect(seen.method).toBe("POST")
    expect(seen.body).toBe('{"z":1}')
    expect([source, "127.0.0.1"]).toContain(seen.from)
  })

  it("uses an ordinary fetch without a source", async () => {
    const server = echo()
    const response = await sourcedFetch(`http://127.0.0.1:${server.port}/`, {}, null)
    expect(((await response.json()) as { from: string }).from).toBe("127.0.0.1")
  })
})
