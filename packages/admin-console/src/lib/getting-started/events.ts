import { z } from "zod"
import { consoleFetch, type ConsoleFetch } from "#lib/console-fetch.ts"
import { gettingStartedResponseSchema, type GettingStartedResponse } from "#lib/getting-started/tasks.ts"

export const GETTING_STARTED_CHANGED_EVENT = "ellmgate:getting-started-changed"

export const RECENT_GETTING_STARTED_STATUS_MS = 2_000

export type GettingStartedChangedDetail = {
  source?: "license" | "task"
}

export type GettingStartedStatus = GettingStartedResponse["data"]

export type GettingStartedStatusRequest = {
  readonly notBefore?: number
}

export type GettingStartedStatusSource = {
  readonly fetch: (request?: GettingStartedStatusRequest) => Promise<GettingStartedStatus | null>
  readonly reset: () => void
}

type PendingStatus = { readonly startedAt: number; readonly promise: Promise<GettingStartedStatus | null> }

const ChangedAt = z.object({ at: z.number().finite() })

export function notifyGettingStartedChanged(detail?: GettingStartedChangedDetail): void {
  if (typeof window === "undefined") return
  window.dispatchEvent(new CustomEvent(GETTING_STARTED_CHANGED_EVENT, { detail: { ...detail, at: Date.now() } }))
}

export function gettingStartedChangedAt(event: Event, now: () => number = Date.now): number {
  const detail = event instanceof CustomEvent ? ChangedAt.safeParse(event.detail) : null
  return detail?.success ? detail.data.at : now()
}

async function requestGettingStartedStatus(send: ConsoleFetch): Promise<GettingStartedStatus | null> {
  const response = await send("/api/v1/getting-started")
  if (!response.ok) return null
  const body = gettingStartedResponseSchema.safeParse(await response.json().catch(() => null))
  return body.success ? body.data.data : null
}

export function createGettingStartedStatusSource(
  send: ConsoleFetch,
  now: () => number = Date.now,
): GettingStartedStatusSource {
  let latest: PendingStatus | null = null

  const start = (): Promise<GettingStartedStatus | null> => {
    const promise = requestGettingStartedStatus(send)
    const pending = { startedAt: now(), promise }
    latest = pending
    promise.catch(() => {
      if (latest === pending) latest = null
    })
    return promise
  }

  return {
    fetch: (request = {}) =>
      request.notBefore !== undefined && latest !== null && latest.startedAt >= request.notBefore
        ? latest.promise
        : start(),
    reset: () => {
      latest = null
    },
  }
}

const browserStatusSource = createGettingStartedStatusSource((path, init) => consoleFetch(path, init))

export function fetchGettingStartedStatus(
  request: GettingStartedStatusRequest = {},
): Promise<GettingStartedStatus | null> {
  if (typeof window === "undefined") return requestGettingStartedStatus(consoleFetch)
  return browserStatusSource.fetch(request)
}

export function recentGettingStartedStatusRequest(now: () => number = Date.now): GettingStartedStatusRequest {
  return { notBefore: now() - RECENT_GETTING_STARTED_STATUS_MS }
}

export async function dismissGettingStartedChecklist(send: ConsoleFetch = consoleFetch): Promise<boolean> {
  const response = await send("/api/v1/getting-started/dismissal", { method: "POST" })
  return response.ok
}

export function checklistOpensOnArrival(status: GettingStartedResponse["data"]): boolean {
  return !status.setupComplete && !status.userState.checklistDismissed
}
