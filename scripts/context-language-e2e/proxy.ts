type Seen = {
  at: number
  method: string
  path: string
  status: number
  request: Record<string, string>
  response: Record<string, string>
}

const port = Number(process.env.PROXY_PORT ?? "0")
const target = process.env.PROXY_TARGET ?? ""
if (!Number.isInteger(port) || port <= 0 || !target) throw new Error("PROXY_PORT and PROXY_TARGET are required")

let seen: Seen[] = []

function ellmgateHeaders(headers: Headers): Record<string, string> {
  return Object.fromEntries([...headers.entries()].filter(([name]) => name.startsWith("x-ellmgate-")))
}

Bun.serve({
  port,
  hostname: "127.0.0.1",
  idleTimeout: 240,
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/__proxylog") return Response.json(seen)
    if (url.pathname === "/__proxyreset") {
      seen = []
      return Response.json({ ok: true })
    }
    const headers = new Headers(request.headers)
    headers.delete("host")
    headers.delete("accept-encoding")
    headers.set("x-forwarded-host", url.host)
    headers.set("x-forwarded-proto", url.protocol.replace(":", ""))
    const hasBody = request.method !== "GET" && request.method !== "HEAD"
    const upstream = await fetch(target + url.pathname + url.search, {
      method: request.method,
      headers,
      body: hasBody ? await request.arrayBuffer() : undefined,
      redirect: "manual",
    })
    seen = [
      ...seen,
      {
        at: Date.now(),
        method: request.method,
        path: url.pathname,
        status: upstream.status,
        request: ellmgateHeaders(request.headers),
        response: ellmgateHeaders(upstream.headers),
      },
    ]
    const out = new Headers(upstream.headers)
    out.delete("content-encoding")
    out.delete("content-length")
    return new Response(upstream.body, { status: upstream.status, headers: out })
  },
})
