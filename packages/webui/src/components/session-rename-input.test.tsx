import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"

type InputModule = typeof import("./session-rename-input")
type SolidWeb = typeof import("solid-js/web")

const registeredHere = !GlobalRegistrator.isRegistered
let module: InputModule
let web: SolidWeb

beforeAll(async () => {
  if (registeredHere) GlobalRegistrator.register()
  web = await import("solid-js/web")
  module = await import("./session-rename-input")
})

afterAll(async () => {
  if (registeredHere) await GlobalRegistrator.unregister()
})

const disposers: Array<() => void> = []

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
  document.body.innerHTML = ""
})

function mount() {
  const host = document.createElement("div")
  document.body.appendChild(host)
  const events: string[] = []
  const dispose = web.render(
    () => (
      <module.SessionRenameInput
        value="Old title"
        onInput={(value) => events.push(`input:${value}`)}
        onCommit={() => events.push("commit")}
        onCancel={() => events.push("cancel")}
      />
    ),
    host,
  )
  disposers.push(dispose)
  const input = host.querySelector("input") as HTMLInputElement
  return { input, events }
}

function press(input: HTMLInputElement, key: string) {
  input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))
}

describe("SessionRenameInput", () => {
  it("saves the new title when focus leaves the field", () => {
    const view = mount()
    view.input.dispatchEvent(new FocusEvent("blur"))
    expect(view.events).toEqual(["commit"])
  })

  it("saves on Enter", () => {
    const view = mount()
    press(view.input, "Enter")
    expect(view.events).toEqual(["commit"])
  })

  it("discards the edit on Escape", () => {
    const view = mount()
    press(view.input, "Escape")
    expect(view.events).toEqual(["cancel"])
  })
})
