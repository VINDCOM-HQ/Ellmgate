import { z } from "zod"
import {
  ClientEvent,
  ClientEventCode,
  ClientEventRoute,
  type ClientEventsRequest,
} from "@vindcom/platform-core/gateway-api/schemas.gen"

export namespace ClientEvents {
  export const MAX_BUFFERED = 20
  export const FLUSH_DELAY_MS = 5_000
  export const RELEASE_GRACE_MS = 15_000
  export const UNKNOWN_VERSION = "unknown"

  const ERROR_CODE = /^[a-z_]{1,64}$/
  const CLIENT_VERSION = /^[A-Za-z0-9.+-]{1,64}$/
  const REQUEST_ID = z.uuid()
  export const BASE_ROUTES: readonly string[] = ["/", "/login", "/auth/callback", "/shared/:id"]

  export type Report = {
    readonly code: ClientEventCode
    readonly errorCode?: string | null
    readonly requestId?: string | null
  }

  export type Sender = (body: ClientEventsRequest) => Promise<void>

  export type Deps = {
    readonly now: () => number
    readonly pathname: () => string
    readonly routes?: () => readonly string[]
    readonly clientVersion: string
    readonly schedule: (run: () => void, delayMs: number) => void
  }

  export type Reporter = {
    record(report: Report): void
    attach(sender: Sender): () => void
    pending(): readonly ClientEvent[]
    flush(): Promise<void>
  }

  function segmentsOf(path: string): readonly string[] {
    return path.split("/").filter((segment) => segment.length > 0)
  }

  function matches(template: string, pathname: string): boolean {
    const expected = segmentsOf(template)
    const actual = segmentsOf(pathname)
    if (expected.length !== actual.length) return false
    return expected.every((segment, index) => segment.startsWith(":") || segment === actual[index])
  }

  export function routeTemplateOf(pathname: string, extraRoutes: readonly string[] = []): ClientEventRoute {
    const template = [...BASE_ROUTES, ...extraRoutes].find((candidate) => matches(candidate, pathname))
    const parsed = ClientEventRoute.safeParse(template)
    return parsed.success ? parsed.data : "other"
  }

  export function errorCodeOf(candidate: unknown): string | undefined {
    return typeof candidate === "string" && ERROR_CODE.test(candidate) ? candidate : undefined
  }

  export function requestIdOf(candidate: unknown): string | undefined {
    if (typeof candidate !== "string") return undefined
    const parsed = REQUEST_ID.safeParse(candidate.toLowerCase())
    return parsed.success ? parsed.data : undefined
  }

  export function clientVersionOf(candidate: string): string {
    return CLIENT_VERSION.test(candidate) ? candidate : UNKNOWN_VERSION
  }

  function eventOf(report: Report, deps: Deps): ClientEvent | null {
    const code = ClientEventCode.safeParse(report.code)
    if (!code.success) return null
    const errorCode = errorCodeOf(report.errorCode)
    const requestId = requestIdOf(report.requestId)
    const parsed = ClientEvent.safeParse({
      code: code.data,
      route: routeTemplateOf(deps.pathname(), deps.routes?.() ?? []),
      clientVersion: clientVersionOf(deps.clientVersion),
      occurredAt: new Date(deps.now()).toISOString(),
      ...(errorCode ? { errorCode } : {}),
      ...(requestId ? { requestId } : {}),
    })
    return parsed.success ? parsed.data : null
  }

  type State = {
    readonly buffer: readonly ClientEvent[]
    readonly sender: Sender | null
    readonly retiring: { readonly sender: Sender; readonly until: number } | null
    readonly scheduled: boolean
    readonly sending: boolean
  }

  const INITIAL: State = { buffer: [], sender: null, retiring: null, scheduled: false, sending: false }

  export function createReporter(deps: Deps): Reporter {
    let state: State = INITIAL

    function update(next: Partial<State>): void {
      state = { ...state, ...next }
    }

    function currentSender(): Sender | null {
      if (state.sender) return state.sender
      if (state.retiring && deps.now() <= state.retiring.until) return state.retiring.sender
      return null
    }

    function scheduleFlush(): void {
      if (state.scheduled || state.buffer.length === 0 || !currentSender()) return
      update({ scheduled: true })
      deps.schedule(() => {
        update({ scheduled: false })
        void flush()
      }, FLUSH_DELAY_MS)
    }

    async function send(sender: Sender, events: readonly ClientEvent[]): Promise<void> {
      update({ sending: true })
      try {
        await sender({ events: [...events] })
      } catch {
        return
      } finally {
        update({ sending: false })
      }
    }

    async function flush(): Promise<void> {
      const sender = currentSender()
      if (!sender || state.sending || state.buffer.length === 0) return
      const batch = state.buffer
      update({ buffer: [] })
      await send(sender, batch)
      scheduleFlush()
    }

    function record(report: Report): void {
      try {
        if (state.sending || state.buffer.length >= MAX_BUFFERED) return
        const event = eventOf(report, deps)
        if (!event) return
        update({ buffer: [...state.buffer, event] })
        scheduleFlush()
      } catch {
        return
      }
    }

    function attach(sender: Sender): () => void {
      try {
        update({ sender, retiring: null })
        scheduleFlush()
      } catch {
        return () => undefined
      }
      return () => {
        if (state.sender !== sender) return
        update({ sender: null, retiring: { sender, until: deps.now() + RELEASE_GRACE_MS } })
      }
    }

    return {
      record,
      attach,
      pending: () => state.buffer,
      flush: () => flush().catch(() => undefined),
    }
  }
}
