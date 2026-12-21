import { afterEach, describe, expect, test } from "bun:test"
import { render } from "solid-js/web"
import { dict as en } from "@/i18n/en"
import { RequestOriginLines } from "./request-origin-lines"
import type { LabelledRequest } from "./request-origin"

const mounted: (() => void)[] = []

afterEach(() => {
  mounted.splice(0).forEach((dispose) => dispose())
  document.body.innerHTML = ""
})

const translate = (key: string, vars?: Record<string, string | number | boolean>) =>
  (en as Record<string, string>)[key]?.replace(/{{\s*(\w+)\s*}}/g, (_, name: string) => String(vars?.[name] ?? "")) ??
  key

function mount(request: LabelledRequest) {
  const host = document.createElement("div")
  document.body.appendChild(host)
  mounted.push(render(() => <RequestOriginLines request={request} t={translate} />, host))
  return host
}

const lines = (host: HTMLElement) =>
  [...host.querySelectorAll('[data-slot="request-origin"] li')].map((line) => line.textContent)

describe("request origin lines", () => {
  test("say which harness check asked and when it ran", () => {
    const host = mount({ harnessCheck: { script: "lint", event: "before_finish" } })
    expect(lines(host)).toEqual(["Harness check lint before finishing"])
    expect(host.querySelector('[data-origin="check"] code')?.textContent).toBe("lint")
  })

  test("say which reviewer a harness check started", () => {
    const host = mount({ harnessCheckSubAgent: { persona: "code-review", event: "file_changed" } })
    expect(lines(host)).toEqual(["Sub-agent code-review started by a harness check after a file changed"])
  })

  test("number an improvement attempt as the engine does", () => {
    expect(lines(mount({ probe: { loopId: "lp_1", index: 1 } }))).toEqual(["Improvement attempt 1"])
  })

  test("call index 0 the base attempt", () => {
    expect(lines(mount({ probe: { loopId: "lp_1", index: 0 } }))).toEqual(["Improvement base attempt"])
  })

  test("render a hostile name as text only", () => {
    const host = mount({ harnessCheck: { script: "<b>x</b>‮", event: "check_failed" } })
    expect(host.querySelector("b")).toBeNull()
    expect(host.querySelector('[data-origin="check"] code')?.textContent).toBe("<b>x</b>")
  })

  test("render nothing for a plain request", () => {
    expect(mount({}).innerHTML).toBe("")
  })
})
