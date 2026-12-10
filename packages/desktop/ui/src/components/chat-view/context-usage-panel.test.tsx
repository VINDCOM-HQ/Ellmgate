import { describe, expect, test } from "bun:test"
import { render } from "solid-js/web"
import { dict as en } from "@/i18n/en"
import type { BreakdownSegment } from "./context-breakdown"
import {
  ContextUsagePanel,
  segmentFill,
  tokensLine,
  type ContextUsageFigures,
  type ContextUsageKey,
  type ContextUsagePanelProps,
} from "./context-usage-panel"

const t = (key: ContextUsageKey, params?: Record<string, string>) =>
  Object.entries(params ?? {}).reduce((text, [name, value]) => text.replace(`{{${name}}}`, value), en[key])

const count = (value: number) => value.toLocaleString("en-US")

const FIGURES: ContextUsageFigures = { total: 32_000, limit: 128_000, usage: 25 }

const SEGMENTS: BreakdownSegment[] = [
  { key: "system", tokens: 8_000, width: 25, percent: "25%" },
  { key: "conversation", tokens: 16_000, width: 50, percent: "50%" },
  { key: "other", tokens: 8_000, width: 25, percent: "25%" },
]

function mount(overrides: Partial<ContextUsagePanelProps> = {}) {
  const host = document.createElement("div")
  document.body.appendChild(host)
  const compacted: number[] = []
  const props: ContextUsagePanelProps = {
    figures: FIGURES,
    segments: SEGMENTS,
    cost: "$0.12",
    canCompact: true,
    onCompact: () => compacted.push(1),
    count,
    t,
    ...overrides,
  }
  const dispose = render(() => <ContextUsagePanel {...props} />, host)
  const slot = (name: string) => host.querySelector(`[data-slot="${name}"]`)
  const compactButton = () => host.querySelector<HTMLButtonElement>('[data-action="context-compact"]')
  const cleanup = () => {
    dispose()
    host.remove()
  }
  return { host, slot, compactButton, compacted, cleanup }
}

describe("ContextUsagePanel", () => {
  test("shows tokens used of the window, the share used and the cost", () => {
    const view = mount()
    expect(view.slot("context-usage-tokens")?.textContent).toBe("32,000 of 128,000 tokens")
    expect(view.slot("context-usage-percent")?.textContent).toBe("25% used")
    expect(view.slot("context-usage-cost")?.textContent).toBe("Cost $0.12")
    view.cleanup()
  })

  test("lists what fills the context with labels and shares", () => {
    const view = mount()
    const rows = [...view.host.querySelectorAll("[data-split]")].map((row) => [
      row.getAttribute("data-split"),
      row.textContent,
    ])
    expect(rows).toEqual([
      ["system", "System25%"],
      ["conversation", "Conversation50%"],
      ["other", "Other25%"],
    ])
    view.cleanup()
  })

  test("the Compact action runs the compaction callback", () => {
    const view = mount()
    const button = view.compactButton()
    expect(button?.textContent).toBe("Compact")
    expect(button?.disabled).toBe(false)
    button?.click()
    expect(view.compacted).toEqual([1])
    view.cleanup()
  })

  test("Compact is disabled when the session cannot be compacted", () => {
    const view = mount({ canCompact: false })
    expect(view.compactButton()?.disabled).toBe(true)
    view.cleanup()
  })

  test("explains that nothing is counted before the first reply", () => {
    const view = mount({ figures: undefined, segments: [] })
    expect(view.slot("context-usage-empty")?.textContent).toBe(en["usage.popover.empty"])
    expect(view.slot("context-usage-tokens")).toBeNull()
    expect(view.slot("context-usage-percent")).toBeNull()
    view.cleanup()
  })

  test("hides the split when no breakdown is available", () => {
    const view = mount({ segments: [] })
    expect(view.slot("context-usage-split")).toBeNull()
    expect(view.slot("context-usage-tokens")).not.toBeNull()
    view.cleanup()
  })
})

describe("tokensLine", () => {
  test("names the window when the model reports one", () => {
    expect(tokensLine(FIGURES, count, t)).toBe("32,000 of 128,000 tokens")
  })

  test("shows only the tokens used when the window is unknown", () => {
    expect(tokensLine({ total: 900, limit: undefined, usage: null }, count, t)).toBe("900 tokens")
  })
})

describe("segmentFill", () => {
  const segment: BreakdownSegment = { key: "tool", tokens: 32_000, width: 100, percent: "100%" }

  test("measures each segment against the context window", () => {
    expect(segmentFill(segment, FIGURES)).toBe(25)
  })

  test("falls back to the tokens used when the window is unknown", () => {
    expect(segmentFill(segment, { total: 64_000, limit: undefined, usage: null })).toBe(50)
  })

  test("never overflows the bar and is empty with nothing counted", () => {
    expect(segmentFill(segment, { total: 64_000, limit: 16_000, usage: 400 })).toBe(100)
    expect(segmentFill(segment, { total: 0, limit: undefined, usage: null })).toBe(0)
  })
})
