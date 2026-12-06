export type Seen = { readonly method: string; readonly path: string; readonly body: string; readonly headers: Headers }

const AUTH_SESSION = "a".repeat(43)

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers })
}

function refused(status: number, code: string): Response {
  return json({ error: { code, message: code, status } }, status, { "x-ellmgate-error-code": code })
}

export class FakeConsole {
  readonly seen: Seen[] = []
  private server: ReturnType<typeof Bun.serve> | null = null
  private counter = 0

  get url(): string {
    if (this.server === null) throw new Error("not running")
    return `http://127.0.0.1:${this.server.port}`
  }

  start(): this {
    this.server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => this.handle(request) })
    return this
  }

  stop(): void {
    this.server?.stop(true)
  }

  private nextId(prefix: string): string {
    this.counter += 1
    return `${prefix}-${this.counter}`
  }

  private async handle(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const body = await request.text()
    this.seen.push({ method: request.method, path: `${url.pathname}${url.search}`, body, headers: request.headers })
    const route = `${request.method} ${url.pathname}`
    if (route === "POST /api/oidc/authorize-challenge") return this.challenge(new URLSearchParams(body))
    if (route === "POST /api/oidc/token") return json({ access_token: this.nextId("token") })
    if (route === "POST /api/v1/browser-sessions") {
      const headers = new Headers()
      headers.append("set-cookie", "__session=session-value-0123456789; Path=/")
      headers.append("set-cookie", "__csrf=csrf-value-0123456789; Path=/")
      return new Response(JSON.stringify({ data: {} }), { status: 201, headers })
    }
    if (route === "GET /api/v1/users")
      return json({ data: [{ id: "owner-id", email: "conformance.owner@example.com" }] })
    if (route === "GET /api/v1/protected") return this.protectedRoute(request)
    if (request.method === "POST" && /^\/api\/v1\/(users|roles|departments)$/.test(url.pathname))
      return json({ data: { id: this.nextId(url.pathname.split("/").pop() ?? "x") } }, 201)
    if (request.method === "DELETE" || url.pathname.endsWith("/archival") || url.pathname.endsWith("/departments"))
      return new Response(null, { status: 204 })
    return refused(404, "not_found")
  }

  private challenge(form: URLSearchParams): Response {
    if (form.has("auth_session")) return json({ authorization_code: this.nextId("code") })
    if (
      (form.get("password") ?? "").length > 0 &&
      this.seen.filter((item) => item.path.includes("authorize")).length === 1
    )
      return json({ error: "insufficient_authorization", auth_session: AUTH_SESSION }, 403)
    return json({ authorization_code: this.nextId("code") })
  }

  private protectedRoute(request: Request): Response {
    if ((request.headers.get("authorization") ?? "").startsWith("Bearer ")) return json({ data: { via: "bearer" } })
    if (!(request.headers.get("cookie") ?? "").includes("__session=")) return refused(401, "unauthorized")
    if (request.headers.get("x-csrf-token") === null) return refused(403, "csrf_required")
    return json({ data: { via: "session" } })
  }
}
