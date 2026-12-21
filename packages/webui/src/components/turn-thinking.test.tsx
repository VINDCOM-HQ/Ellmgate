import { afterAll, afterEach, beforeAll, expect, it } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"

const register = !GlobalRegistrator.isRegistered
let view: typeof import("@ellmgate-ai/ui/chat/turn-thinking")
let dom: typeof import("solid-js/web")
let solid: typeof import("solid-js")
let dispose: () => void

beforeAll(async () => {
  if (register) GlobalRegistrator.register()
  view = await import("@ellmgate-ai/ui/chat/turn-thinking")
  dom = await import("solid-js/web")
  solid = await import("solid-js")
})
afterEach(() => {
  dispose()
  document.body.replaceChildren()
})
afterAll(async () => {
  if (register) await GlobalRegistrator.unregister()
})

function mount(settled = false) {
  const host = document.createElement("div")
  document.body.append(host)
  const [replying, setReplying] = solid.createSignal(false)
  const [text, setText] = solid.createSignal("Fixture preview")
  dispose = dom.render(() => <view.TurnThinking text={text()} replying={replying()} settled={settled} />, host)
  const button = host.querySelector("button")!
  const panel = document.getElementById(button.getAttribute("aria-controls")!)!
  return { button, panel, setReplying, setText, expanded: () => button.getAttribute("aria-expanded") }
}

it("closes on the first visible reply and keeps a manual selection through later updates", () => {
  const { button, panel, expanded, setReplying, setText } = mount()
  expect(expanded()).toBe("true")
  setReplying(true)
  expect(expanded()).toBe("false")
  expect(panel.getAttribute("aria-hidden")).toBe("true")
  setReplying(false)
  expect(expanded()).toBe("false")
  button.click()
  setText("Additional preview")
  setReplying(true)
  expect(expanded()).toBe("true")
  expect(panel.textContent).toContain("Additional preview")
})

it("keeps the preview open while a keyboard reader is focused inside it", () => {
  const { panel, expanded, setReplying } = mount()
  const reader = panel.querySelector<HTMLElement>('[data-slot="thinking-text"]')!
  reader.focus()
  setReplying(true)
  expect(document.activeElement).toBe(reader)
  expect(expanded()).toBe("true")
})

it("opens recorded thinking only on request for a completed turn", () => {
  const { expanded, button } = mount(true)
  expect(expanded()).toBe("false")
  button.click()
  expect(expanded()).toBe("true")
})

it("preserves the reader's choice when a live reply becomes the saved reply", () => {
  const host = document.createElement("div")
  document.body.append(host)
  const [manual, setManual] = solid.createSignal<boolean>()
  const [settled, setSettled] = solid.createSignal(false)
  dispose = dom.render(() => (
    <view.TurnThinking
      text="Fixture preview"
      replying={true}
      settled={settled()}
      manualOpen={manual()}
      onManualChange={setManual}
    />
  ), host)
  const button = host.querySelector("button")!
  expect(button.getAttribute("aria-expanded")).toBe("false")
  button.click()
  setSettled(true)
  expect(manual()).toBe(true)
  expect(button.getAttribute("aria-expanded")).toBe("true")
  button.click()
  expect(manual()).toBe(false)
})
