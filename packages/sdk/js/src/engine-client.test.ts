import { describe, expect, it } from "bun:test"
import { clientHeaderValue, connectEngine, engineHeaders, workspaceHeaderValue } from "./engine-client.js"
import { PRODUCT_VERSION } from "./generated/contract.gen.js"
import { isUuidV7 } from "./request-id.js"

type Captured = { headers: Headers; url: string; method: string }

function recordingFetch(captured: Captured[]): typeof fetch {
  const record = async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const request = new Request(input, init)
    captured.push({ headers: request.headers, url: request.url, method: request.method })
    return Response.json({ status: "ready" })
  }
  return Object.assign(record, fetch)
}

async function sent(options: Parameters<typeof connectEngine>[0]): Promise<Captured> {
  const captured: Captured[] = []
  const client = connectEngine({ baseUrl: "http://127.0.0.1:4096", ...options, fetch: recordingFetch(captured) })
  await client.getSystemHealth()
  const [first] = captured
  if (!first) throw new Error("no request was sent")
  return first
}

describe("connectEngine request ids", () => {
  it("sends a fresh UUIDv7 x-request-id on every call and ignores a static one", async () => {
    const captured: Captured[] = []
    const client = connectEngine({
      baseUrl: "http://127.0.0.1:4096",
      headers: { "x-request-id": "static-id" },
      fetch: recordingFetch(captured),
    })
    await client.getSystemHealth()
    await client.getSystemHealth()
    const ids = captured.map((request) => request.headers.get("x-request-id") ?? "")
    expect(ids).toHaveLength(2)
    expect(ids.every(isUuidV7)).toBe(true)
    expect(ids[0]).not.toBe(ids[1])
  })
})

describe("connectEngine", () => {
  it("calls v1 paths", async () => {
    const request = await sent({})
    expect(request.method).toBe("GET")
    expect(request.url).toBe("http://127.0.0.1:4096/api/v1/system/health")
  })

  it("sends the desktop client header by default", async () => {
    const request = await sent({})
    expect(request.headers.get("x-ellmgate-client")).toBe(`desktop/${PRODUCT_VERSION}; api=1; rev=1`)
  })

  it("sends the client header of the named interface", async () => {
    const request = await sent({ client: { type: "vscode", version: "0.1.0" } })
    expect(request.headers.get("x-ellmgate-client")).toBe("vscode/0.1.0; api=1; rev=1")
  })

  it("refuses a client version that could inject a header", () => {
    expect(() => clientHeaderValue({ type: "tui", version: "1.0\r\nx-evil: 1" })).toThrow()
    expect(() => clientHeaderValue({ type: "tui", version: "1.0; api=9" })).toThrow()
    expect(() => connectEngine({ client: { type: "tui", version: "" } })).toThrow()
  })

  it("always percent-encodes the workspace", async () => {
    expect((await sent({ workspace: "/repo" })).headers.get("x-ellmgate-workspace")).toBe("%2Frepo")
    expect((await sent({ workspace: "C:\\work\\repo one" })).headers.get("x-ellmgate-workspace")).toBe(
      encodeURIComponent("C:\\work\\repo one"),
    )
    expect((await sent({ workspace: "/work/zoë/项目" })).headers.get("x-ellmgate-workspace")).toBe(
      encodeURIComponent("/work/zoë/项目"),
    )
    expect(workspaceHeaderValue("/a%b")).toBe("%2Fa%25b")
  })

  it("refuses an empty workspace", () => {
    expect(() => connectEngine({ workspace: "" })).toThrow(/workspace/)
  })

  it("sends no workspace header without a workspace", async () => {
    expect((await sent({})).headers.has("x-ellmgate-workspace")).toBe(false)
  })

  it("keeps caller headers but never lets them replace the handshake headers", async () => {
    const request = await sent({
      workspace: "/repo",
      headers: { authorization: "Basic abc", "x-ellmgate-client": "tui/9; api=9; rev=9", "x-ellmgate-workspace": "/x" },
    })
    expect(request.headers.get("authorization")).toBe("Basic abc")
    expect(request.headers.get("x-ellmgate-client")).toBe(`desktop/${PRODUCT_VERSION}; api=1; rev=1`)
    expect(request.headers.get("x-ellmgate-workspace")).toBe("%2Frepo")
  })

  it("accepts a Headers instance as caller headers", () => {
    const headers = engineHeaders({ headers: new Headers({ authorization: "Bearer t" }) })
    expect(headers.authorization).toBe("Bearer t")
  })

  it("leaves the caller's options object untouched", async () => {
    const captured: Captured[] = []
    const headers = { authorization: "Basic abc" }
    const client = { type: "tui", version: "0.1.0" } as const
    const options = {
      baseUrl: "http://127.0.0.1:4096",
      workspace: "/repo",
      client,
      headers,
      fetch: recordingFetch(captured),
    }
    const snapshot = JSON.stringify({ ...options, fetch: undefined })
    await connectEngine(options).getSystemHealth()
    expect(options.headers).toBe(headers)
    expect(headers).toEqual({ authorization: "Basic abc" })
    expect(JSON.stringify({ ...options, fetch: undefined })).toBe(snapshot)
    expect(captured).toHaveLength(1)
  })

  it("leaves the request object untouched when it adds no idle timeout", async () => {
    const seen: Request[] = []
    const original = globalThis.fetch
    const stub = async (input: Parameters<typeof fetch>[0]) => {
      if (input instanceof Request) seen.push(input)
      return Response.json({ status: "ready" })
    }
    globalThis.fetch = Object.assign(stub, original)
    try {
      await connectEngine({ baseUrl: "http://127.0.0.1:4096" }).getSystemHealth()
    } finally {
      globalThis.fetch = original
    }
    expect(seen).toHaveLength(1)
    expect(Object.hasOwn(seen[0] ?? {}, "timeout")).toBe(false)
  })
})
