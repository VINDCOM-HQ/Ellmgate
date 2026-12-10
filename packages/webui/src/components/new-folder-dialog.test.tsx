import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"

type DialogModule = typeof import("./new-folder-dialog")
type SolidWeb = typeof import("solid-js/web")

const registeredHere = !GlobalRegistrator.isRegistered
let dialog: DialogModule
let web: SolidWeb

beforeAll(async () => {
  if (registeredHere) GlobalRegistrator.register()
  web = await import("solid-js/web")
  dialog = await import("./new-folder-dialog")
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
  const created: string[] = []
  const closed: number[] = []
  const dispose = web.render(
    () => <dialog.NewFolderDialog onCreate={(name) => created.push(name)} onClose={() => closed.push(1)} />,
    host,
  )
  disposers.push(dispose)
  const input = () => document.querySelector('input[name="folder-name"]') as HTMLInputElement
  const button = (label: string) =>
    Array.from(document.querySelectorAll("button")).find((candidate) => candidate.textContent?.trim() === label)
  const type = (value: string) => {
    input().value = value
    input().dispatchEvent(new InputEvent("input", { bubbles: true }))
  }
  const submit = () => {
    const form = document.querySelector("form") as HTMLFormElement
    form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }))
  }
  return { created, closed, input, button, type, submit }
}

async function tick(): Promise<void> {
  await Promise.resolve()
}

describe("NewFolderDialog", () => {
  it("opens as a labelled dialog with the name field focused", async () => {
    const view = mount()
    await tick()
    expect(document.querySelector('[role="dialog"]')?.getAttribute("aria-labelledby")).toBe("webui-new-folder-title")
    expect(document.activeElement).toBe(view.input())
  })

  it("creates the folder with the trimmed name when the form is submitted", () => {
    const view = mount()
    view.type("  Research  ")
    view.submit()
    expect(view.created).toEqual(["Research"])
    expect(view.closed).toHaveLength(1)
  })

  it("keeps Create disabled and creates nothing for a blank name", () => {
    const view = mount()
    view.type("   ")
    expect(view.button("Create")?.disabled).toBe(true)
    view.submit()
    expect(view.created).toEqual([])
    expect(view.closed).toEqual([])
  })

  it("closes without creating on Escape", () => {
    const view = mount()
    view.type("Draft")
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    expect(view.created).toEqual([])
    expect(view.closed).toHaveLength(1)
  })

  it("closes without creating on Cancel", () => {
    const view = mount()
    view.type("Draft")
    view.button("Cancel")?.click()
    expect(view.created).toEqual([])
    expect(view.closed).toHaveLength(1)
  })

  it("renames a folder with its current name filled in", () => {
    const host = document.createElement("div")
    document.body.appendChild(host)
    const renamed: string[] = []
    const dispose = web.render(
      () => (
        <dialog.NewFolderDialog
          title="Rename folder"
          submitLabel="Rename"
          initialName="Drafts"
          onCreate={(name) => renamed.push(name)}
          onClose={() => undefined}
        />
      ),
      host,
    )
    disposers.push(dispose)
    const input = document.querySelector('input[name="folder-name"]') as HTMLInputElement
    expect(input.value).toBe("Drafts")
    expect(document.querySelector("h2")?.textContent?.trim()).toBe("Rename folder")
    input.value = "  Reports  "
    input.dispatchEvent(new InputEvent("input", { bubbles: true }))
    const form = document.querySelector("form") as HTMLFormElement
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
    expect(renamed).toEqual(["Reports"])
  })
})
