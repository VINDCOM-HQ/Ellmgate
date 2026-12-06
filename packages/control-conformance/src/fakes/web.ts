import { CONTROL_HEADER } from "../upstream/server"
import { hostAllowed, MISDIRECTED, readJson, tokenMatches } from "../upstream/guard"
import { Fixture } from "../case/fixtures"
import { FakeScript } from "./schema"

export type FakeWebOptions = { readonly port: number; readonly controlToken: string }

const EMPTY_SCRIPT: FakeScript.Web = { search: [], pages: [] }

const HTML = "text/html; charset=utf-8"

export function pageContent(page: FakeScript.Page): {
  readonly body: Uint8Array | string
  readonly contentType: string
} {
  if (page.fixture === undefined) return { body: page.body, contentType: page.contentType ?? HTML }
  return { body: Fixture.bytes(page.fixture), contentType: page.contentType ?? Fixture.mimeType(page.fixture) }
}

export function pageKey(host: string, path: string): string {
  return `http://${host.toLowerCase().replace(/:80$/, "")}${path}`
}

export function searchReply(script: FakeScript.Web, query: string): unknown {
  const match = script.search.find((item) => item.match === undefined || query.includes(item.match))
  return {
    query,
    results: (match?.results ?? []).map((result) => ({ ...result, engines: ["conformance"] })),
    unresponsive_engines: [],
  }
}

export function pageStatus(method: string, scripted: FakeScript.Page | undefined): number {
  const accepted = scripted?.method === "POST" ? method === "POST" : method === "GET" || method === "HEAD"
  if (!accepted) return 405
  return scripted?.status ?? 404
}

export function requestedPage(request: Request): { readonly host: string; readonly path: string } | null {
  const host = request.headers.get("host")
  if (host === null || host.length === 0) return null
  const url = new URL(request.url)
  return { host: host.toLowerCase().replace(/:80$/, ""), path: `${url.pathname}${url.search}` }
}

export class FakeWeb {
  private readonly journal: FakeScript.WebRequest[] = []
  private script: FakeScript.Web = EMPTY_SCRIPT
  private server: ReturnType<typeof Bun.serve> | null = null

  constructor(private readonly options: FakeWebOptions) {}

  get port(): number {
    if (this.server === null) throw new Error("the fake web host is not running")
    return this.server.port ?? this.options.port
  }

  start(): void {
    this.server = Bun.serve({
      hostname: "127.0.0.1",
      port: this.options.port,
      fetch: (request) => this.handle(request),
    })
  }

  stop(): void {
    this.server?.stop(true)
    this.server = null
  }

  private async handle(request: Request): Promise<Response> {
    if (hostAllowed(request, this.port)) return this.local(request)
    if (request.method === "CONNECT") return new Response(null, { status: 405 })
    const page = requestedPage(request)
    if (page === null) return MISDIRECTED()
    return this.page(page.host, page.path, request.method)
  }

  private page(host: string, path: string, method: string): Response {
    const scripted = this.script.pages.find((item) => item.url === pageKey(host, path))
    const status = pageStatus(method, scripted)
    this.journal.push({ kind: "page", host, path, query: null, status })
    if (scripted === undefined || status === 405) return new Response("not found", { status })
    const content = pageContent(scripted)
    return new Response(content.body, { status, headers: { "content-type": content.contentType } })
  }

  private async local(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname.startsWith("/__control/")) return this.control(request, url.pathname)
    if (url.pathname === "/config") {
      return Response.json({ engines: [{ name: "conformance", enabled: true, categories: ["general"] }] })
    }
    if (url.pathname === "/search" && request.method === "GET") {
      const query = url.searchParams.get("q") ?? ""
      this.journal.push({ kind: "search", host: "search", path: "/search", query: url.search, status: 200 })
      return Response.json(searchReply(this.script, query))
    }
    return Response.json({ error: "not found" }, { status: 404 })
  }

  private async control(request: Request, path: string): Promise<Response> {
    if (!tokenMatches(request.headers.get(CONTROL_HEADER), this.options.controlToken))
      return Response.json({ error: "forbidden" }, { status: 403 })
    if (path === "/__control/journal" && request.method === "GET") return Response.json({ entries: this.journal })
    if (path === "/__control/reset" && request.method === "POST") {
      this.journal.length = 0
      this.script = EMPTY_SCRIPT
      return new Response(null, { status: 204 })
    }
    if (path === "/__control/script" && request.method === "POST") {
      const script = FakeScript.Web.safeParse(await readJson(request))
      if (!script.success) return Response.json({ error: "invalid script" }, { status: 400 })
      this.script = script.data
      return new Response(null, { status: 204 })
    }
    return Response.json({ error: "not found" }, { status: 404 })
  }
}
