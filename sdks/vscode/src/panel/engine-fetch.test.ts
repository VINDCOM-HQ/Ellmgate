import { expect, it } from "bun:test"
import { fetchEngine } from "./engine-fetch"

it("refuses globally disabled certificate verification in production", async () => {
  const mode = process.env.ELLMGATE_ENV
  const rejection = process.env.NODE_TLS_REJECT_UNAUTHORIZED
  try {
    process.env.ELLMGATE_ENV = "production"
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0"
    await expect(fetchEngine("https://127.0.0.1:9")).rejects.toThrow("cannot be disabled")
  } finally {
    if (mode === undefined) delete process.env.ELLMGATE_ENV
    else process.env.ELLMGATE_ENV = mode
    if (rejection === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = rejection
  }
})

it("refuses redirects instead of contacting the Engine response's destination", async () => {
  let destinationRequests = 0
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname === "/redirect") {
        return new Response(null, { status: 307, headers: { Location: "/destination" } })
      }
      destinationRequests++
      return new Response("ready")
    },
  })
  try {
    await expect(fetchEngine(new URL("/redirect", server.url), { redirect: "follow" })).rejects.toThrow()
    expect(destinationRequests).toBe(0)
    expect(await (await fetchEngine(new URL("/destination", server.url))).text()).toBe("ready")
  } finally {
    await server.stop(true)
  }
})
