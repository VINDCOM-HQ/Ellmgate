import { readFileSync } from "node:fs"
import { CLIENT_HEADER, WORKSPACE_HEADER, clientHeaderValue, workspaceHeaderValue } from "@ellmgate-ai/sdk/handshake"

export type Context = {
  admin_url: string
  gateway_url: string
  mock_url: string
  proxy_url: string
  engine_url: string
  engine_password: string
  directory: string
  engine_managed_dir: string
  engine_disable_autocompact_env: string
  tenant_id: string
  token: string
  second_token: string
  user_a: string
  user_b: string
  non_admin_session: { sessionId: string; csrfToken: string }
  admin_db_url: string
  gateway_db_url: string
  small_model: string
  compaction_model: string
}

export type Reply = { status: number; headers: Headers; text: string; json: unknown }

const contextPath = process.argv[2]
if (!contextPath) throw new Error("usage: bun checks.ts <context.json> [section...]")
export const CONTEXT = JSON.parse(readFileSync(contextPath, "utf8")) as Context

const results: { name: string; passed: boolean }[] = []

export function record(name: string, passed: boolean, evidence: string): void {
  results.push({ name, passed })
  process.stdout.write(`${passed ? "PASS" : "FAIL"} ${name} :: ${evidence}\n`)
}

export function summary(): number {
  const failed = results.filter((result) => !result.passed)
  process.stdout.write(`SUMMARY ${results.length - failed.length} passed, ${failed.length} failed\n`)
  return failed.length > 0 ? 1 : 0
}

export async function send(
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Reply> {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? headers : { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  const parsed = (() => {
    try {
      return text ? (JSON.parse(text) as unknown) : null
    } catch {
      return null
    }
  })()
  return { status: response.status, headers: response.headers, text, json: parsed }
}

let adminSession: { sessionId: string; csrfToken: string } | null = null

async function freshAdminSession(): Promise<{ sessionId: string; csrfToken: string }> {
  const minted = await send(
    "POST",
    `${CONTEXT.admin_url}/__e2e/wiki-fixture/sessions`,
    { role: "enterprise" },
    {
      Origin: CONTEXT.admin_url,
    },
  )
  const body = (minted.json as { data?: { sessionId?: string; csrfToken?: string } } | null)?.data ?? {}
  if (minted.status !== 201 || !body.sessionId || !body.csrfToken)
    throw new Error(`fixture session failed ${minted.status}`)
  return { sessionId: body.sessionId, csrfToken: body.csrfToken }
}

export async function admin(method: string, path: string, body?: unknown): Promise<Reply> {
  adminSession = adminSession ?? (await freshAdminSession())
  const call = (session: { sessionId: string; csrfToken: string }) =>
    send(method, CONTEXT.admin_url + path, body, {
      Cookie: `__session=${session.sessionId}`,
      "x-csrf-token": session.csrfToken,
      Origin: CONTEXT.admin_url,
    })
  const first = await call(adminSession)
  if (first.status !== 401) return first
  adminSession = await freshAdminSession()
  return call(adminSession)
}

export function nonAdmin(method: string, path: string, body?: unknown): Promise<Reply> {
  const session = CONTEXT.non_admin_session
  return send(method, CONTEXT.admin_url + path, body, {
    Cookie: `__session=${session.sessionId}`,
    "x-csrf-token": session.csrfToken,
    Origin: CONTEXT.admin_url,
  })
}

export function gateway(
  method: string,
  path: string,
  body?: unknown,
  token = CONTEXT.token,
  extra: Record<string, string> = {},
): Promise<Reply> {
  return send(method, CONTEXT.gateway_url + path, body, { Authorization: `Bearer ${token}`, ...extra })
}

export const ENGINE_CLIENT = clientHeaderValue({ type: "tui", version: "0.1.0+e2e" })

export function engineHeaders(workspace = CONTEXT.directory): Record<string, string> {
  return {
    Authorization: `Basic ${Buffer.from(`ellmgate:${CONTEXT.engine_password}`).toString("base64")}`,
    [CLIENT_HEADER]: ENGINE_CLIENT,
    [WORKSPACE_HEADER]: workspaceHeaderValue(workspace),
  }
}

export function engine(method: string, path: string, body?: unknown, workspace = CONTEXT.directory): Promise<Reply> {
  return send(method, CONTEXT.engine_url + path, body, engineHeaders(workspace))
}

export type MockEntry = {
  at: number
  path: string
  model: string
  stream: boolean
  summary: boolean
  overflow: boolean
  promptTokens: number
  roles: string[]
  system: string[]
  contents: string[]
}

export async function mockReset(control: Record<string, unknown> = {}): Promise<void> {
  await send("POST", `${CONTEXT.mock_url}/__reset`, {})
  if (Object.keys(control).length > 0) await send("POST", `${CONTEXT.mock_url}/__control`, control)
}

export async function mockControl(control: Record<string, unknown>): Promise<void> {
  await send("POST", `${CONTEXT.mock_url}/__control`, control)
}

export async function mockEntries(): Promise<MockEntry[]> {
  const reply = await send("GET", `${CONTEXT.mock_url}/__log`)
  return (reply.json as { entries: MockEntry[] }).entries
}

export type ProxySeen = {
  at: number
  method: string
  path: string
  status: number
  request: Record<string, string>
  response: Record<string, string>
}

export async function proxyReset(): Promise<void> {
  await send("GET", `${CONTEXT.proxy_url}/__proxyreset`)
}

export async function proxySeen(): Promise<ProxySeen[]> {
  return (await send("GET", `${CONTEXT.proxy_url}/__proxylog`)).json as ProxySeen[]
}

export function sleep(ms: number): Promise<void> {
  return Bun.sleep(ms)
}

export const POLICY_SETTLE_MS = 32_000

export function sseEvents(text: string): { event: string; data: string }[] {
  return text
    .split(/\r?\n\r?\n/)
    .map((frame) => {
      const lines = frame.split(/\r?\n/)
      const event =
        lines
          .find((line) => line.startsWith("event:"))
          ?.slice(6)
          .trim() ?? "message"
      const data = lines
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n")
      return { event, data }
    })
    .filter((frame) => frame.data.length > 0)
}

export function parseJson(text: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(text) as unknown
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export async function psql(url: string, sql: string): Promise<string> {
  const child = Bun.spawn(["psql", url, "-v", "ON_ERROR_STOP=1", "-Atc", sql], { stdout: "pipe", stderr: "pipe" })
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  if (code !== 0) throw new Error(`psql failed: ${err.trim()}`)
  return out.trim()
}
