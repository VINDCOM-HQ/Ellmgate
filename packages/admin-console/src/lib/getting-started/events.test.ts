import { describe, expect, it } from "bun:test"
import { createConsoleFetch } from "#lib/console-fetch.ts"
import type { GettingStartedResponse } from "./tasks.ts"
import {
  RECENT_GETTING_STARTED_STATUS_MS,
  checklistOpensOnArrival,
  createGettingStartedStatusSource,
  dismissGettingStartedChecklist,
  gettingStartedChangedAt,
  recentGettingStartedStatusRequest,
} from "./events.ts"

function status(checklistDismissed: boolean, setupComplete = false): GettingStartedResponse["data"] {
  return {
    tasks: [],
    summary: { total: 2, complete: 0, requiredTotal: 2, requiredComplete: 0 },
    setupComplete,
    userState: { checklistDismissed },
  }
}

describe("getting started checklist dismissal", () => {
  it("posts the dismissal to /api/v1/getting-started/dismissal with the CSRF header and keeps the checklist closed afterwards", async () => {
    const sent: Array<{ readonly path: string; readonly init: RequestInit }> = []
    const client = createConsoleFetch({
      fetch: async (path, init) => {
        sent.push({ path, init })
        return new Response(null, { status: 204 })
      },
      csrfToken: () => "csrf-getting-started",
      requestId: () => "0192f1c2-7a4e-7fee-9dcc-bbaa99887766",
    })

    expect(checklistOpensOnArrival(status(false))).toBe(true)
    expect(await dismissGettingStartedChecklist(client.fetch)).toBe(true)

    expect(sent).toHaveLength(1)
    expect(sent[0]?.path).toBe("/api/v1/getting-started/dismissal")
    expect(sent[0]?.init.method).toBe("POST")
    expect(new Headers(sent[0]?.init.headers).get("x-csrf-token")).toBe("csrf-getting-started")
    expect(checklistOpensOnArrival(status(true))).toBe(false)
    expect(checklistOpensOnArrival(status(false, true))).toBe(false)
  })

  it("reports a refused dismissal so the checklist is not treated as dismissed", async () => {
    const client = createConsoleFetch({
      fetch: async () => new Response(null, { status: 403 }),
      csrfToken: () => "",
      requestId: () => "0192f1c2-7a4e-7fee-9dcc-bbaa99887766",
    })
    expect(await dismissGettingStartedChecklist(client.fetch)).toBe(false)
  })
})

describe("getting started status refreshes", () => {
  function source() {
    const clock = { now: 10_000 }
    const sent: string[] = []
    const release: Array<() => void> = []
    const statusSource = createGettingStartedStatusSource(
      (path) => {
        sent.push(path)
        return new Promise<Response>((resolve) => {
          release.push(() => resolve(Response.json({ data: status(false) })))
        })
      },
      () => clock.now,
    )
    const releaseAll = () => release.splice(0).forEach((resolve) => resolve())
    return { clock, sent, statusSource, releaseAll }
  }

  it("shares one request between the arrival refreshes of the layout, the page and the checklist", async () => {
    const { clock, sent, statusSource, releaseAll } = source()
    const recent = () => recentGettingStartedStatusRequest(() => clock.now)
    const layout = statusSource.fetch(recent())
    const page = statusSource.fetch(recent())
    clock.now += 50
    const checklist = statusSource.fetch(recent())
    releaseAll()
    const results = await Promise.all([layout, page, checklist])
    expect(sent).toEqual(["/api/v1/getting-started"])
    expect(results.every((result) => result?.setupComplete === false)).toBe(true)
  })

  it("asks again once the shared answer is older than the recent window", async () => {
    const { clock, sent, statusSource, releaseAll } = source()
    const first = statusSource.fetch(recentGettingStartedStatusRequest(() => clock.now))
    releaseAll()
    await first
    clock.now += RECENT_GETTING_STARTED_STATUS_MS + 1
    const second = statusSource.fetch(recentGettingStartedStatusRequest(() => clock.now))
    releaseAll()
    await second
    expect(sent).toHaveLength(2)
  })

  it("never answers a change with a request that started before the change", async () => {
    const { clock, sent, statusSource, releaseAll } = source()
    const before = statusSource.fetch(recentGettingStartedStatusRequest(() => clock.now))
    clock.now += 5
    const changedAt = clock.now
    const layoutAfterSave = statusSource.fetch({ notBefore: changedAt })
    const pageAfterSave = statusSource.fetch({ notBefore: changedAt })
    releaseAll()
    await Promise.all([before, layoutAfterSave, pageAfterSave])
    expect(sent).toHaveLength(2)
  })

  it("always sends a request when no freshness bound is given", async () => {
    const { sent, statusSource, releaseAll } = source()
    const first = statusSource.fetch()
    const second = statusSource.fetch()
    releaseAll()
    await Promise.all([first, second])
    expect(sent).toHaveLength(2)
  })

  it("reads the change time from the event and falls back to now for a foreign event", () => {
    expect(gettingStartedChangedAt(new CustomEvent("x", { detail: { source: "task", at: 42 } }))).toBe(42)
    expect(gettingStartedChangedAt(new CustomEvent("x", { detail: { at: "soon" } }), () => 7)).toBe(7)
    expect(gettingStartedChangedAt(new Event("x"), () => 9)).toBe(9)
  })
})
