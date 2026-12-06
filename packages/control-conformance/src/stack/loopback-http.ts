import { createHash } from "node:crypto"
import http from "node:http"

export type SourceAddress = string | null

const NO_BODY_STATUSES = [101, 204, 205, 304]
const UNAVAILABLE = /EADDRNOTAVAIL|EINVAL|bind/i

export function loopbackSource(seed: string): string {
  const byte = createHash("sha256").update(seed).digest()[0] ?? 0
  return `127.0.0.${2 + (byte % 250)}`
}

function headerList(headers: Headers): Record<string, string> {
  return Object.fromEntries([...headers.entries()])
}

function responseHeaders(raw: http.IncomingHttpHeaders): Headers {
  const headers = new Headers()
  for (const [name, value] of Object.entries(raw)) {
    if (value === undefined) continue
    for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item)
  }
  return headers
}

function send(url: URL, init: RequestInit, source: string | null, body: string | undefined): Promise<Response> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: url.hostname,
        port: url.port,
        path: `${url.pathname}${url.search}`,
        method: init.method ?? "GET",
        headers: headerList(new Headers(init.headers)),
        ...(source === null ? {} : { localAddress: source }),
        timeout: 120_000,
      },
      (response) => {
        const chunks: Buffer[] = []
        response.on("data", (chunk: Buffer) => chunks.push(chunk))
        response.on("end", () => {
          const status = response.statusCode ?? 0
          const payload = NO_BODY_STATUSES.includes(status) ? null : Buffer.concat(chunks)
          resolve(new Response(payload, { status, headers: responseHeaders(response.headers) }))
        })
        response.on("error", reject)
      },
    )
    request.on("timeout", () => request.destroy(new Error("the request timed out")))
    init.signal?.addEventListener("abort", () => request.destroy(new Error("the request was aborted")), { once: true })
    request.on("error", reject)
    request.end(body)
  })
}

export async function sourcedFetch(input: string, init: RequestInit, source: SourceAddress): Promise<Response> {
  if (source === null) return fetch(input, init)
  const url = new URL(input)
  if (url.protocol !== "http:") return fetch(input, init)
  if (init.body !== undefined && init.body !== null && typeof init.body !== "string")
    throw new Error("a sourced request body must be text")
  const body = init.body ?? undefined
  try {
    return await send(url, init, source, body)
  } catch (error) {
    if (error instanceof Error && UNAVAILABLE.test(error.message)) return send(url, init, null, body)
    throw error
  }
}
