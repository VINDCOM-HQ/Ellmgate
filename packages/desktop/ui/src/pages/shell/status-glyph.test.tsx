import { afterEach, describe, expect, test } from "bun:test"
import { render } from "solid-js/web"
import { StatusGlyph } from "./session-item-parts"
import type { SessionIndicator } from "./session-status"

const mounted: (() => void)[] = []

afterEach(() => {
  mounted.splice(0).forEach((dispose) => dispose())
  document.body.innerHTML = ""
})

function mount(state: SessionIndicator, agentTinted?: boolean) {
  const host = document.createElement("div")
  document.body.appendChild(host)
  mounted.push(render(() => <StatusGlyph state={state} agentTinted={agentTinted} />, host))
  return host
}

const ring = (host: HTMLElement) => host.querySelector('[data-slot="agent-idle-ring"]')

describe("session row status glyph", () => {
  test("an idle row whose agent has a colour shows a ring in that colour", () => {
    const host = mount("idle", true)
    expect(ring(host)?.className).toContain("border-current")
    expect(host.querySelector('[data-component="glyph"]')).toBeNull()
  })

  test("an idle row with no agent colour keeps the quiet dash", () => {
    const host = mount("idle", false)
    expect(ring(host)).toBeNull()
    expect(host.querySelector('[data-component="glyph"]')).not.toBeNull()
  })

  test("attention states keep their own filled dot over the agent colour", () => {
    const tones = (["error", "permission", "unseen"] as const).map((state) => {
      const host = mount(state, true)
      return { ring: ring(host), dot: host.querySelector("span.rounded-full")?.className ?? "" }
    })
    expect(tones.map((tone) => tone.ring)).toEqual([null, null, null])
    expect(tones.map((tone) => tone.dot.split(" ").find((name) => name.startsWith("bg-")))).toEqual([
      "bg-diff-delete",
      "bg-warning",
      "bg-link",
    ])
  })
})
