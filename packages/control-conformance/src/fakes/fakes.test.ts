import { afterEach, describe, expect, it } from "bun:test"
import { connect } from "node:net"
import { ControlCase } from "../case/schema"
import { CONTROL_HEADER } from "../upstream/server"
import { fakeFailures, loadFake, mcpFailures, readJournals, webFailures } from "./control"
import { fakeGatewayEnv, fakeIdpBase, neededFakes } from "./env"
import { FakeMcp, serverNameOf, toolListing } from "./mcp"
import { freshState } from "../stack/state"
import { FakeScript } from "./schema"
import { certificateSteps, LEAF_EXTENSIONS, needsRenewal, opensslCommand, tlsPaths } from "./tls"
import { FakeWeb, pageContent, pageKey, pageStatus, searchReply } from "./web"

const TOKEN = "t".repeat(64)
const SECRET = "s".repeat(64)
const stoppers: (() => void)[] = []

afterEach(() => {
  for (const stop of stoppers.splice(0)) stop()
})

function mcp(): FakeMcp {
  const server = new FakeMcp({ port: 0, controlToken: TOKEN, secret: SECRET, tls: null })
  server.start()
  stoppers.push(() => server.stop())
  return server
}

function web(): FakeWeb {
  const server = new FakeWeb({ port: 0, controlToken: TOKEN })
  server.start()
  stoppers.push(() => server.stop())
  return server
}

function rpc(port: number, server: string, message: unknown, secret: string | null = null): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/mcp/${server}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(secret === null ? {} : { authorization: `Bearer ${secret}` }) },
    body: JSON.stringify(message),
  })
}

describe("fake MCP server", () => {
  it("holds a tool's answer for its scripted delay, so a gateway timeout can fire first", async () => {
    const server = mcp()
    const endpoint = { base: `http://127.0.0.1:${server.port}`, controlToken: TOKEN, caFile: null }
    await loadFake(
      endpoint,
      { servers: { lookup: { tools: [{ name: "slow", result: "late", delayMs: 400 }, { name: "fast", result: "now" }] } } },
      "MCP server",
    )
    const call = (name: string) =>
      rpc(server.port, "lookup", { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: {} } })
    const fastStarted = performance.now()
    expect(((await (await call("fast")).json()) as { result: { content: { text: string }[] } }).result.content[0]?.text).toBe("now")
    expect(performance.now() - fastStarted).toBeLessThan(300)
    const slowStarted = performance.now()
    const slow = (await (await call("slow")).json()) as { result: { content: { text: string }[] } }
    expect(performance.now() - slowStarted).toBeGreaterThanOrEqual(390)
    expect(slow.result.content[0]?.text).toBe("late")
  })

  it("refuses a tool delay outside 0 to 30 seconds", () => {
    expect(FakeScript.McpTool.safeParse({ name: "slow", delayMs: 30_001 }).success).toBe(false)
    expect(FakeScript.McpTool.safeParse({ name: "slow", delayMs: -1 }).success).toBe(false)
    expect(FakeScript.McpTool.parse({ name: "fast" }).delayMs).toBe(0)
  })

  it("answers the streamable HTTP handshake, lists scripted tools and records tool calls", async () => {
    const server = mcp()
    const endpoint = { base: `http://127.0.0.1:${server.port}`, controlToken: TOKEN, caFile: null }
    await loadFake(endpoint, { servers: { lookup: { tools: [{ name: "find", result: "found it" }] } } }, "MCP server")
    const init = await rpc(server.port, "lookup", {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-11-25" },
    })
    expect(init.headers.get("mcp-session-id")).toBeTruthy()
    expect(((await init.json()) as { result: { protocolVersion: string } }).result.protocolVersion).toBe("2025-11-25")
    expect((await rpc(server.port, "lookup", { jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202)
    const list = (await (await rpc(server.port, "lookup", { jsonrpc: "2.0", id: 2, method: "tools/list" })).json()) as {
      result: { tools: { name: string }[] }
    }
    expect(list.result.tools.map((tool) => tool.name)).toEqual(["find"])
    const call = (await (
      await rpc(server.port, "lookup", {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "find", arguments: { q: "needle" } },
      })
    ).json()) as { result: { content: { text: string }[] } }
    expect(call.result.content[0]?.text).toBe("found it")
    const journals = await readJournals({ mcp: endpoint, web: null })
    expect(journals.mcp.map((entry) => entry.method)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/list",
      "tools/call",
    ])
    expect(journals.mcp[3]).toMatchObject({ server: "lookup", tool: "find", arguments: '{"q":"needle"}' })
  })

  it("refuses an unscripted server, a missing secret and a foreign Host header", async () => {
    const server = mcp()
    const endpoint = { base: `http://127.0.0.1:${server.port}`, controlToken: TOKEN, caFile: null }
    await loadFake(endpoint, { servers: { locked: { requireSecret: true, tools: [{ name: "x" }] } } }, "MCP server")
    expect((await rpc(server.port, "other", { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(404)
    expect((await rpc(server.port, "locked", { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401)
    expect((await rpc(server.port, "locked", { jsonrpc: "2.0", id: 1, method: "tools/list" }, SECRET)).status).toBe(200)
    const journal = await readJournals({ mcp: endpoint, web: null })
    expect(journal.mcp.map((entry) => entry.authorised)).toEqual([false, true])
    const control = await fetch(`http://127.0.0.1:${server.port}/__control/journal`)
    expect(control.status).toBe(403)
  })

  it("serves a scripted feed file to GET and refuses GET on a server without one", async () => {
    const server = mcp()
    const endpoint = { base: `http://127.0.0.1:${server.port}`, controlToken: TOKEN, caFile: null }
    await loadFake(
      endpoint,
      {
        servers: {
          feed: { tools: [{ name: "x" }], feed: { body: "threat.fixture.invalid\n" } },
          plain: { tools: [{ name: "x" }] },
        },
      },
      "MCP server",
    )
    const served = await fetch(`${endpoint.base}/mcp/feed`)
    expect(served.status).toBe(200)
    expect(served.headers.get("content-type")).toBe("text/plain; charset=utf-8")
    expect(await served.text()).toBe("threat.fixture.invalid\n")
    expect((await fetch(`${endpoint.base}/mcp/plain`)).status).toBe(405)
  })

  it("lists a scripted tool's annotations and leaves them off a tool that has none", () => {
    const server = FakeScript.McpServer.parse({
      tools: [{ name: "find", annotations: { readOnlyHint: true, destructiveHint: false } }, { name: "plain" }],
    })
    expect(toolListing(server)).toEqual({
      tools: [
        {
          name: "find",
          description: "A conformance tool",
          inputSchema: { type: "object", properties: {} },
          annotations: { readOnlyHint: true, destructiveHint: false },
        },
        { name: "plain", description: "A conformance tool", inputSchema: { type: "object", properties: {} } },
      ],
    })
    expect(FakeScript.McpServer.safeParse({ tools: [{ name: "x", annotations: { readOnly: true } }] }).success).toBe(
      false,
    )
  })

  it("only accepts simple server names in the path", () => {
    expect(serverNameOf("/mcp/lookup")).toBe("lookup")
    expect(serverNameOf("/mcp/../x")).toBeNull()
    expect(serverNameOf("/other/lookup")).toBeNull()
  })
})

function proxied(port: number, host: string, path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () =>
      socket.write(`GET http://${host}${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`),
    )
    const chunks: string[] = []
    socket.on("data", (chunk) => chunks.push(chunk.toString()))
    socket.on("end", () => resolve(chunks.join("")))
    socket.on("error", reject)
  })
}

describe("fake web host", () => {
  it("answers SearXNG searches and serves scripted pages to proxied requests, recording both", async () => {
    const server = web()
    const endpoint = { base: `http://127.0.0.1:${server.port}`, controlToken: TOKEN, caFile: null }
    await loadFake(
      endpoint,
      {
        search: [{ match: "needle", results: [{ url: "http://allowed.fixture.invalid/a", title: "A" }] }],
        pages: [{ url: "http://allowed.fixture.invalid/a", body: "page body" }],
      },
      "web host",
    )
    const search = (await (await fetch(`${endpoint.base}/search?q=find+needle&format=json`)).json()) as {
      results: { url: string }[]
    }
    expect(search.results.map((result) => result.url)).toEqual(["http://allowed.fixture.invalid/a"])
    const page = await proxied(server.port, "allowed.fixture.invalid", "/a")
    expect(page.startsWith("HTTP/1.1 200")).toBe(true)
    expect(page.endsWith("page body")).toBe(true)
    expect((await proxied(server.port, "blocked.fixture.invalid", "/b")).startsWith("HTTP/1.1 404")).toBe(true)
    const journal = (await readJournals({ mcp: null, web: endpoint })).web
    expect(journal.map((entry) => `${entry.kind} ${entry.host} ${entry.status}`)).toEqual([
      "search search 200",
      "page allowed.fixture.invalid 200",
      "page blocked.fixture.invalid 404",
    ])
  })

  it("serves a generated fixture with its own content type unless the page names one", () => {
    const png = pageContent(
      FakeScript.Page.parse({ url: "http://img.fixture.invalid/a.png", fixture: { type: "png" } }),
    )
    expect(png.contentType).toBe("image/png")
    expect(png.body instanceof Uint8Array && [...png.body.slice(1, 4)]).toEqual([0x50, 0x4e, 0x47])
    const declared = pageContent(
      FakeScript.Page.parse({
        url: "http://img.fixture.invalid/b",
        fixture: { type: "png" },
        contentType: "image/gif",
      }),
    )
    expect(declared.contentType).toBe("image/gif")
    expect(pageContent(FakeScript.Page.parse({ url: "http://a.fixture.invalid/", body: "x" }))).toEqual({
      body: "x",
      contentType: "text/html; charset=utf-8",
    })
  })

  it("answers a page scripted for POST only to POST, and every other page only to GET or HEAD", () => {
    const posted = FakeScript.Page.parse({ url: "http://scanner.fixture.invalid/scan", method: "POST", body: "{}" })
    const fetched = FakeScript.Page.parse({ url: "http://a.fixture.invalid/", status: 201 })
    expect(pageStatus("POST", posted)).toBe(200)
    expect(pageStatus("GET", posted)).toBe(405)
    expect(pageStatus("GET", fetched)).toBe(201)
    expect(pageStatus("HEAD", fetched)).toBe(201)
    expect(pageStatus("POST", fetched)).toBe(405)
    expect(pageStatus("GET", undefined)).toBe(404)
    expect(pageStatus("POST", undefined)).toBe(405)
  })

  it("keys pages by host and path and picks the first matching search", () => {
    expect(pageKey("Allowed.Fixture.Invalid:80", "/a?b=1")).toBe("http://allowed.fixture.invalid/a?b=1")
    const script = FakeScript.Web.parse({
      search: [{ match: "x", results: [] }, { results: [{ url: "http://b.fixture.invalid/" }] }],
    })
    expect(searchReply(script, "y")).toMatchObject({ results: [{ url: "http://b.fixture.invalid/" }] })
  })

  it("keeps its control routes behind the control token", async () => {
    const server = web()
    const response = await fetch(`http://127.0.0.1:${server.port}/__control/reset`, {
      method: "POST",
      headers: { [CONTROL_HEADER]: "wrong" },
    })
    expect(response.status).toBe(403)
  })
})

describe("fake expectations", () => {
  const calls: FakeScript.McpCall[] = [
    { server: "lookup", method: "tools/list", tool: null, arguments: null, authorised: true },
    { server: "lookup", method: "tools/call", tool: "find", arguments: '{"q":"needle"}', authorised: true },
  ]

  it("counts MCP tool calls by tool, server and argument text", () => {
    const check = (value: unknown) => ControlCase.McpCallCheck.parse(value)
    expect(
      mcpFailures([check({ tool: "find" }), check({ tool: "find", argumentsInclude: ["needle"] })], calls),
    ).toEqual([])
    expect(mcpFailures([check({ tool: "drop", times: 0 })], calls)).toEqual([])
    expect(mcpFailures([check({ method: "tools/list", server: "lookup", times: 1 })], calls)).toEqual([])
    expect(mcpFailures([check({ method: "initialize" })], calls)).toEqual(["the MCP initialize request was never made"])
    expect(mcpFailures([check({ tool: "find", times: 2 })], calls)).toEqual([
      "the MCP call to find was made 1 time(s), expected 2",
    ])
    expect(mcpFailures([check({ tool: "find", server: "other" })], calls)).toEqual([
      "the MCP call to find on other was never made",
    ])
  })

  it("counts web requests by host, kind and path", () => {
    const requests: FakeScript.WebRequest[] = [
      { kind: "page", host: "allowed.fixture.invalid", path: "/a", query: null, status: 200 },
    ]
    const check = (value: unknown) => ControlCase.WebRequestCheck.parse(value)
    expect(webFailures([check({ host: "allowed.fixture.invalid", path: "/a" })], requests)).toEqual([])
    expect(webFailures([check({ host: "blocked.fixture.invalid", times: 0 })], requests)).toEqual([])
    const expectation = ControlCase.Expectation.parse({ webRequests: [{ host: "allowed.fixture.invalid", times: 0 }] })
    expect(fakeFailures(expectation, { mcp: [], web: requests })).toEqual([
      "the web request to allowed.fixture.invalid was made 1 time(s), expected 0",
    ])
  })
})

describe("fake wiring", () => {
  it("points the gateway at the fakes only when a case asks for them", () => {
    const state = freshState({})
    expect(fakeGatewayEnv(state, "C:\\state", [])).toEqual({})
    expect(fakeGatewayEnv(state, "C:\\state", ["web"])).toEqual({
      GATEWAY_WEB_SEARCH_URL: `http://127.0.0.1:${state.ports.web}`,
      GATEWAY_OUTBOUND_PROXY: `http://127.0.0.1:${state.ports.web}`,
      GATEWAY_OUTBOUND_PROXY_RESOLVES_NAMES: "true",
    })
    expect(fakeGatewayEnv(state, "C:\\state", ["mcp"]).GATEWAY_EXTRA_CA_FILE).toBe(tlsPaths("C:\\state").ca)
    expect(neededFakes([{}, { mcp: {} }])).toEqual(["mcp"])
    expect(neededFakes([{ web: {} }, { mcp: {} }])).toEqual(["mcp", "web"])
    expect(fakeGatewayEnv(state, "C:\state", ["idp"]).GATEWAY_EXTRA_CA_FILE).toBe(tlsPaths("C:\state").ca)
    expect(neededFakes([{ idp: {} }, { web: {} }])).toEqual(["web", "idp"])
    expect(fakeIdpBase(state)).toBe(`https://127.0.0.1:${state.ports.idp}`)
  })

  it("makes a CA and a leaf for 127.0.0.1 and finds openssl on PATH or in Git for Windows", () => {
    const tls = tlsPaths("C:\\state")
    const steps = certificateSteps(tls)
    expect(steps[0]).toContain("basicConstraints=critical,CA:TRUE")
    expect(steps[2]).toContain(tls.cert)
    expect(LEAF_EXTENSIONS).toContain("subjectAltName=IP:127.0.0.1")
    expect(
      opensslCommand(
        "linux",
        () => "/usr/bin/openssl",
        () => false,
      ),
    ).toBe("/usr/bin/openssl")
    expect(
      opensslCommand(
        "win32",
        () => null,
        (path) => path.includes("usr"),
      ),
    ).toContain("Git\\usr\\bin")
    expect(() =>
      opensslCommand(
        "linux",
        () => null,
        () => true,
      ),
    ).toThrow("openssl")
  })
})

describe("fake TLS renewal", () => {
  it("renews a certificate that is missing, unreadable or close to expiry", () => {
    const now = new Date("2026-11-28T00:00:00Z")
    expect(needsRenewal(new Date("2026-12-20T00:00:00Z"), now)).toBe(false)
    expect(needsRenewal(new Date("2026-11-29T00:00:00Z"), now)).toBe(true)
    expect(needsRenewal(new Date(Number.NaN), now)).toBe(true)
  })

  it("counts only authorised MCP calls when a check asks for them", () => {
    const calls: FakeScript.McpCall[] = [
      { server: "locked", method: "tools/call", tool: "x", arguments: "{}", authorised: false },
    ]
    const check = ControlCase.McpCallCheck.parse({ tool: "x", authorised: true })
    expect(mcpFailures([check], calls)).toEqual(["the MCP call to x was never made"])
    expect(mcpFailures([{ ...check, authorised: false }], calls)).toEqual([])
  })
})
