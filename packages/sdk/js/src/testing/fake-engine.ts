import { ENGINE_API_REVISION, ENGINE_API_VERSION } from "../generated/contract.gen.js"
import { CLIENT_HEADER, WORKSPACE_HEADER } from "../engine-client.js"
import { UPDATE_ELLMGATE_TEXT, UPDATE_EXTENSION_TEXT } from "../engine-refusal.js"
import { HANDSHAKE_REFUSAL_STATUS } from "../handshake.js"
import { REQUEST_ID_HEADER, isUuidV7, uuidV7 } from "../request-id.js"
import {
  loadRecordedExchanges,
  loadRouteCatalog,
  loadStreamingOperations,
  type CatalogRoute,
  type RecordedExchange,
} from "./recorded-exchanges.js"

export const FAKE_ENGINE_URL = "http://127.0.0.1:4096"
const PREFERRED_CASES = ["basic", "ok"]
const CLIENT_PATTERN = /^(tui|desktop|vscode|bot)\/[^;\s]+; api=([0-9]+); rev=([0-9]+)$/
const ABSOLUTE_PATH = /^(\/|[A-Za-z]:[\\/])/

export type FakeEngineOptions = {
  readonly baseUrl?: string
  readonly cases?: Readonly<Record<string, string>>
  readonly exchanges?: readonly RecordedExchange[]
}

export type ReceivedRequest = {
  readonly operationId: string | null
  readonly method: string
  readonly path: string
  readonly pathParams: Readonly<Record<string, string>>
  readonly query: Readonly<Record<string, string>>
  readonly headers: Readonly<Record<string, string>>
  readonly body: unknown
}

export type FakeEngine = {
  readonly baseUrl: string
  readonly fetch: typeof fetch
  handle(request: Request): Promise<Response>
  received(): readonly ReceivedRequest[]
}

type Route = CatalogRoute & { readonly pattern: RegExp; readonly names: readonly string[] }
type Matched = { readonly route: Route; readonly pathParams: Record<string, string> }

function routeOf(entry: CatalogRoute): Route {
  const names = [...entry.path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1] ?? "")
  const source = entry.path
    .split(/\{[^}]+\}/)
    .map((part) => part.replace(/[.*+?^$()|[\]\\]/g, "\\$&"))
    .join("([^/]+)")
  return { ...entry, pattern: new RegExp(`^${source}$`), names }
}

function match(routes: readonly Route[], method: string, pathname: string): Matched | null {
  const found = routes
    .filter((route) => route.method === method)
    .map((route) => ({ route, groups: route.pattern.exec(pathname) }))
    .find((candidate) => candidate.groups !== null)
  if (!found?.groups) return null
  const groups = found.groups
  return {
    route: found.route,
    pathParams: Object.fromEntries(
      found.route.names.map((name, index) => [name, decodeURIComponent(groups[index + 1] ?? "")]),
    ),
  }
}

function defaultExchange(candidates: readonly RecordedExchange[]): RecordedExchange | undefined {
  const succeeded = candidates.filter((entry) => entry.response.status >= 200 && entry.response.status < 400)
  return PREFERRED_CASES.map((name) => succeeded.find((entry) => entry.case === name)).find(Boolean) ?? succeeded[0]
}

function chosenExchanges(options: FakeEngineOptions): ReadonlyMap<string, RecordedExchange> {
  const all = options.exchanges ?? loadRecordedExchanges()
  const operations = [...new Set(all.map((entry) => entry.operationId))]
  const chosen = operations.flatMap((operationId) => {
    const candidates = all.filter((entry) => entry.operationId === operationId)
    const wanted = options.cases?.[operationId]
    const picked =
      wanted === undefined ? defaultExchange(candidates) : candidates.find((entry) => entry.case === wanted)
    if (wanted !== undefined && !picked) throw new Error(`no recorded exchange ${operationId}.${wanted}`)
    return picked ? [[operationId, picked] as const] : []
  })
  const unknown = Object.keys(options.cases ?? {}).filter((operationId) => !operations.includes(operationId))
  if (unknown.length > 0) throw new Error(`no recorded exchanges for ${unknown.join(", ")}`)
  return new Map(chosen)
}

function errorResponse(status: number, code: string, message: string): Response {
  return Response.json(
    { error: { code, message, status } },
    { status, headers: { "x-ellmgate-error-code": code, "x-ellmgate-api-revision": String(ENGINE_API_REVISION) } },
  )
}

function handshakeRefusal(header: string | null): Response | null {
  const parsed = CLIENT_PATTERN.exec(header ?? "")
  if (!parsed || Number(parsed[2]) !== ENGINE_API_VERSION) {
    return errorResponse(HANDSHAKE_REFUSAL_STATUS, "client_api_unsupported", UPDATE_EXTENSION_TEXT)
  }
  if (Number(parsed[3]) > ENGINE_API_REVISION)
    return errorResponse(HANDSHAKE_REFUSAL_STATUS, "engine_update_required", UPDATE_ELLMGATE_TEXT)
  return null
}

function decodedWorkspace(header: string): string | null {
  try {
    return decodeURIComponent(header)
  } catch {
    return null
  }
}

function workspaceRefusal(route: Route, header: string | null): Response | null {
  if (!route.workspaceScoped || header === null) return null
  const workspace = decodedWorkspace(header)
  const valid =
    workspace !== null &&
    ABSOLUTE_PATH.test(workspace) &&
    !workspace.includes("\0") &&
    !workspace.split(/[\\/]/).includes("..")
  return valid ? null : errorResponse(400, "invalid_workspace", "The workspace path is not valid")
}

function frames(body: unknown): string {
  const list = Array.isArray(body) ? body : [body]
  return list
    .map((frame) => {
      const event = typeof frame === "object" && frame !== null && "event" in frame ? String(frame.event) : "message"
      return `event: ${event}\ndata: ${JSON.stringify(frame)}\n\n`
    })
    .join("")
}

function replay(exchange: RecordedExchange, streaming: boolean): Response {
  const { status, body } = exchange.response
  const revision = { "x-ellmgate-api-revision": String(ENGINE_API_REVISION) }
  if (status < 200) return errorResponse(500, "internal_error", "Internal error")
  if (status >= 400)
    return Response.json(body, { status, headers: { ...revision, "x-ellmgate-error-code": errorCode(body) } })
  if (body === undefined) return new Response(null, { status, headers: revision })
  if (streaming)
    return new Response(frames(body), { status, headers: { ...revision, "content-type": "text/event-stream" } })
  return Response.json(body, { status, headers: revision })
}

function assignedRequestId(request: Request): string {
  const presented = request.headers.get(REQUEST_ID_HEADER)?.trim() ?? ""
  return isUuidV7(presented) ? presented : uuidV7()
}

function withRequestIdInBody(body: unknown, requestId: string): unknown {
  if (typeof body !== "object" || body === null || !("error" in body)) return body
  const { error } = body
  if (typeof error !== "object" || error === null) return body
  return { ...body, error: { ...error, requestId } }
}

async function correlated(response: Response, requestId: string): Promise<Response> {
  const headers = new Headers(response.headers)
  headers.set(REQUEST_ID_HEADER, requestId)
  const isJsonError = response.status >= 400 && headers.get("content-type")?.startsWith("application/json")
  if (!isJsonError) return new Response(response.body, { status: response.status, headers })
  const body = withRequestIdInBody(await response.json(), requestId)
  return Response.json(body, { status: response.status, headers })
}

function errorCode(body: unknown): string {
  if (typeof body !== "object" || body === null || !("error" in body)) return "internal_error"
  const error = body.error
  return typeof error === "object" && error !== null && "code" in error ? String(error.code) : "internal_error"
}

async function bodyOf(request: Request): Promise<unknown> {
  const text = await request.text()
  if (text === "") return undefined
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

export function createFakeEngine(options: FakeEngineOptions = {}): FakeEngine {
  const baseUrl = options.baseUrl ?? FAKE_ENGINE_URL
  const routes = loadRouteCatalog().map(routeOf)
  const exchanges = chosenExchanges(options)
  const streaming = loadStreamingOperations()
  let log: readonly ReceivedRequest[] = []

  const answer = async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    const matched = match(routes, request.method.toUpperCase(), url.pathname)
    const entry: ReceivedRequest = {
      operationId: matched?.route.operationId ?? null,
      method: request.method.toUpperCase(),
      path: url.pathname,
      pathParams: matched?.pathParams ?? {},
      query: Object.fromEntries(url.searchParams.entries()),
      headers: Object.fromEntries(request.headers.entries()),
      body: await bodyOf(request),
    }
    log = [...log, entry]
    if (!matched) return errorResponse(404, "not_found", "Not found")
    const refusal =
      handshakeRefusal(request.headers.get(CLIENT_HEADER)) ??
      workspaceRefusal(matched.route, request.headers.get(WORKSPACE_HEADER))
    if (refusal) return refusal
    const exchange = exchanges.get(matched.route.operationId)
    if (!exchange) return errorResponse(500, "internal_error", "Internal error")
    return replay(exchange, streaming.has(matched.route.operationId))
  }

  const handle = async (request: Request): Promise<Response> =>
    correlated(await answer(request), assignedRequestId(request))

  const send = (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
    handle(new Request(input, init))

  return {
    baseUrl,
    fetch: Object.assign(send, fetch),
    handle,
    received: () => log,
  }
}
