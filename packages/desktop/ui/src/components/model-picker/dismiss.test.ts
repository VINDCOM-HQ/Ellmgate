import { describe, expect, test } from "bun:test"
import { containedIn, watchDismissal, type DismissReason } from "./dismiss"

function harness(hasContent = true) {
  const root = document.createElement("div")
  const panel = document.createElement("div")
  const anchor = document.createElement("button")
  const outside = document.createElement("span")
  root.append(panel, anchor, outside)
  document.body.append(root)
  const reasons: DismissReason[] = []
  const target = new EventTarget()
  const release = watchDismissal({
    regions: () => [panel, anchor],
    hasContent: () => hasContent,
    dismiss: (reason) => reasons.push(reason),
    target,
  })
  const fire = (type: string, origin: Node) => {
    const event = new Event(type)
    Object.defineProperty(event, "target", { value: origin })
    target.dispatchEvent(event)
  }
  return { panel, anchor, outside, reasons, release, fire, target, cleanup: () => root.remove() }
}

describe("containedIn", () => {
  test("treats non-nodes as inside and checks each region", () => {
    const panel = document.createElement("div")
    const child = document.createElement("span")
    panel.append(child)
    expect(containedIn(null, [panel])).toBe(true)
    expect(containedIn(child, [undefined, panel])).toBe(true)
    expect(containedIn(document.createElement("p"), [panel])).toBe(false)
  })
})

describe("watchDismissal", () => {
  test("dismisses on outside pointer and focus but not inside", () => {
    const view = harness()
    view.fire("pointerdown", view.panel)
    view.fire("focusin", view.anchor)
    expect(view.reasons).toEqual([])
    view.fire("pointerdown", view.outside)
    view.fire("focusin", view.outside)
    expect(view.reasons).toEqual(["outside", "outside"])
    view.release()
    view.cleanup()
  })

  test("ignores focus changes before the panel exists", () => {
    const view = harness(false)
    view.fire("focusin", view.outside)
    expect(view.reasons).toEqual([])
    view.release()
    view.cleanup()
  })

  test("dismisses on Escape and stops listening after release", () => {
    const view = harness()
    view.target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))
    view.target.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }))
    expect(view.reasons).toEqual(["escape"])
    view.release()
    view.fire("pointerdown", view.outside)
    expect(view.reasons).toEqual(["escape"])
    view.cleanup()
  })
})
