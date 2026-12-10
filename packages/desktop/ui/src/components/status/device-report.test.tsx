import { afterEach, describe, expect, test } from "bun:test"
import { Show, Suspense } from "solid-js"
import { render } from "solid-js/web"
import { shadowAiReportView, type ShadowAiReportView } from "@ellmgate-ai/sdk/device-report-view"
import { createDeviceReportPoll } from "./device-report"

const REPORT_VIEW = shadowAiReportView([
  {
    kind: "shadow_ai_inventory",
    status: "sent",
    generatedAt: "2026-11-28T08:00:00.000Z",
    sentAt: "2026-11-28T08:01:00.000Z",
    truncated: false,
    items: [{ id: "cli.ollama.ollama", name: "Ollama CLI", category: "cli_tool" }],
  },
])

type Deferred = {
  promise: Promise<ShadowAiReportView | undefined>
  resolve: (view: ShadowAiReportView | undefined) => void
}

function deferred(): Deferred {
  const handle: { resolve?: (view: ShadowAiReportView | undefined) => void } = {}
  const promise = new Promise<ShadowAiReportView | undefined>((resolve) => {
    handle.resolve = resolve
  })
  return { promise, resolve: (view) => handle.resolve?.(view) }
}

const mounted: Array<() => void> = []

afterEach(() => {
  mounted.splice(0).forEach((dispose) => dispose())
  document.body.replaceChildren()
})

function mountUnderSuspense(load: () => Promise<ShadowAiReportView | undefined>, refreshMs = 60_000) {
  const host = document.createElement("div")
  document.body.appendChild(host)
  mounted.push(
    render(() => {
      const report = createDeviceReportPoll(load, refreshMs)
      return (
        <Suspense fallback={<p data-testid="fallback" />}>
          <section data-testid="page">
            <Show when={report()} fallback={<span data-testid="no-report" />}>
              {(view) => <span data-testid="report">{view().status}</span>}
            </Show>
          </section>
        </Suspense>
      )
    }, host),
  )
  return host
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("device report poll", () => {
  test("a report still loading does not suspend the page that reads it", () => {
    const pending = deferred()
    const host = mountUnderSuspense(() => pending.promise)

    expect(host.querySelector('[data-testid="fallback"]')).toBeNull()
    expect(host.querySelector('[data-testid="page"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="no-report"]')).not.toBeNull()
  })

  test("shows the report once the engine answers", async () => {
    const pending = deferred()
    const host = mountUnderSuspense(() => pending.promise)

    pending.resolve(REPORT_VIEW)
    await settle()

    expect(host.querySelector('[data-testid="report"]')?.textContent).toBe("sent")
  })

  test("a request the engine refuses shows no report", async () => {
    const host = mountUnderSuspense(() => Promise.reject(new Error("refused")))
    await settle()

    expect(host.querySelector('[data-testid="fallback"]')).toBeNull()
    expect(host.querySelector('[data-testid="no-report"]')).not.toBeNull()
  })

  test("a refresh that is still loading keeps the last report on screen", async () => {
    const answers = [deferred(), deferred()]
    const calls: number[] = []
    const host = mountUnderSuspense(() => {
      calls.push(calls.length)
      return (answers[calls.length - 1] ?? deferred()).promise
    }, 5)

    answers[0]?.resolve(REPORT_VIEW)
    await settle()
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(calls.length).toBeGreaterThan(1)
    expect(host.querySelector('[data-testid="fallback"]')).toBeNull()
    expect(host.querySelector('[data-testid="report"]')?.textContent).toBe("sent")
  })

  test("stops polling when the reader is disposed", async () => {
    const calls: number[] = []
    mountUnderSuspense(() => {
      calls.push(calls.length)
      return Promise.resolve(undefined)
    }, 5)

    mounted.splice(0).forEach((dispose) => dispose())
    const before = calls.length
    await new Promise((resolve) => setTimeout(resolve, 30))

    expect(calls.length).toBe(before)
  })
})
