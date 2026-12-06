import { z } from "zod"
import { REQUEST_ID_HEADER, uuidV7 } from "@vindcom/platform-core/http/request-id"
import { HouseClient } from "@vindcom/platform-core/http/client-header"
import {
  ERROR_CODE_HEADER,
  errorCodeOf,
  errorDetailsOf,
  errorMessageOf,
  parseErrorText,
} from "@vindcom/platform-core/http/error-body"
import { getCsrfToken } from "#lib/auth-session.ts"
import { BrowserSessionPaths } from "#lib/browser-session-paths.ts"

export type ConsoleFetch = (path: string, init?: RequestInit) => Promise<Response>

export type ConsoleHealth = z.infer<typeof ConsoleHealthValue>

export type ConsoleFetchEvent =
  | { readonly kind: "response"; readonly path: string; readonly status: number; readonly health: ConsoleHealth | null }
  | { readonly kind: "unauthorized"; readonly path: string }
  | { readonly kind: "network_error"; readonly path: string }

export type ConsoleFetchListener = (event: ConsoleFetchEvent) => void | Promise<void>

export interface ConsoleFetchDeps {
  readonly fetch: (path: string, init: RequestInit) => Promise<Response>
  readonly csrfToken: () => string
  readonly requestId: () => string
}

export interface ConsoleFetchClient {
  readonly fetch: ConsoleFetch
  readonly subscribe: (listener: ConsoleFetchListener) => () => void
}

const CONSOLE_CLIENT = HouseClient.current(HouseClient.ADMIN_CONSOLE)
const IDEMPOTENCY_KEY_HEADER = "idempotency-key"
const SAFE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"])
const ConsoleHealthValue = z.enum(["ok", "degraded", "error"])
const DataMember = z.object({ data: z.unknown() })
const CONSOLE_PATH = /^\/(?![/\\])/

function assertConsolePath(path: string): void {
  if (!CONSOLE_PATH.test(path)) throw new TypeError("consoleFetch only calls admin console paths")
}

function healthOf(response: Response): ConsoleHealth | null {
  const parsed = ConsoleHealthValue.safeParse(response.headers.get("x-ellmgate-system-health"))
  return parsed.success ? parsed.data : null
}

function requestHeaders(deps: ConsoleFetchDeps, init: RequestInit | undefined): Headers {
  const headers = new Headers(init?.headers)
  const method = (init?.method ?? "GET").toUpperCase()
  if (!headers.has("accept")) headers.set("accept", "application/json")
  headers.set(REQUEST_ID_HEADER, deps.requestId())
  headers.set(HouseClient.HEADER, CONSOLE_CLIENT)
  headers.delete("x-csrf-token")
  if (!SAFE_METHODS.has(method)) {
    const token = deps.csrfToken()
    if (token) headers.set("x-csrf-token", token)
  }
  if (method === "POST" && !headers.has(IDEMPOTENCY_KEY_HEADER)) headers.set(IDEMPOTENCY_KEY_HEADER, uuidV7())
  return headers
}

async function notify(listeners: ReadonlySet<ConsoleFetchListener>, event: ConsoleFetchEvent): Promise<void> {
  await Promise.all(
    [...listeners].map(async (listener) => {
      try {
        await listener(event)
      } catch {
        return
      }
    }),
  )
}

export function createConsoleFetch(deps: ConsoleFetchDeps): ConsoleFetchClient {
  const listeners = new Set<ConsoleFetchListener>()

  async function send(path: string, init?: RequestInit): Promise<Response> {
    assertConsolePath(path)
    const request: RequestInit = { ...init, credentials: "same-origin", headers: requestHeaders(deps, init) }
    let response: Response
    try {
      response = await deps.fetch(path, request)
    } catch (error) {
      await notify(listeners, { kind: "network_error", path })
      throw error
    }
    await notify(listeners, { kind: "response", path, status: response.status, health: healthOf(response) })
    if (response.status === 401 && !BrowserSessionPaths.isSignInFamily(path)) {
      await notify(listeners, { kind: "unauthorized", path })
    }
    return response
  }

  function subscribe(listener: ConsoleFetchListener): () => void {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  return { fetch: send, subscribe }
}

const browserClient = createConsoleFetch({
  fetch: (path, init) => globalThis.fetch(path, init),
  csrfToken: () => getCsrfToken(),
  requestId: () => uuidV7(),
})

export const consoleFetch: ConsoleFetch = browserClient.fetch

export const onConsoleFetch = browserClient.subscribe

export class ConsoleApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: string | null,
    readonly requestId: string | null,
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message)
    this.name = "ConsoleApiError"
  }
}

export const UNEXPECTED_REPLY = "unexpected_reply"

export async function consoleApiError(response: Response, fallback: string): Promise<ConsoleApiError> {
  const text = await response.text().catch(() => "")
  const envelope = parseErrorText(text)
  return new ConsoleApiError(
    response.status,
    errorMessageOf(envelope, fallback),
    errorCodeOf(envelope, response.headers.get(ERROR_CODE_HEADER)),
    envelope?.error.requestId ?? null,
    errorDetailsOf(envelope),
  )
}

export async function readConsoleData<T>(response: Response, schema: z.ZodType<T>, fallback: string): Promise<T> {
  if (!response.ok) throw await consoleApiError(response, fallback)
  const body: unknown = await response.json().catch(() => undefined)
  const member = DataMember.safeParse(body)
  const data = schema.safeParse(member.success ? member.data.data : undefined)
  if (!data.success) throw new ConsoleApiError(response.status, fallback, UNEXPECTED_REPLY, null)
  return data.data
}

export async function consoleData<T>(
  path: string,
  schema: z.ZodType<T>,
  fallback: string,
  init?: RequestInit,
): Promise<T> {
  return readConsoleData(await consoleFetch(path, init), schema, fallback)
}
