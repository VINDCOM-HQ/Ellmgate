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
    () => (
      <dialog.NewFolderDialog
        onCreate={async (name) => {
          created.push(name)
          return true
        }}
        onClose={() => closed.push(1)}
      />
    ),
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

  it("creates the folder with the trimmed name when the form is submitted", async () => {
    const view = mount()
    view.type("  Research  ")
    view.submit()
    await tick()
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
    view.input().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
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

  it("retries the move without creating a duplicate folder", async () => {
    const host = document.createElement("div")
    document.body.appendChild(host)
    const created: string[] = []
    const attempts: (string | null)[] = []
    let closed = false
    disposers.push(
      web.render(
        () => (
          <dialog.NewFolderDialog
            move={{
              current: null,
              folders: () => [],
              create: async (name) => {
                created.push(name)
                return "stored-folder"
              },
              apply: async (id) => {
                attempts.push(id)
                return attempts.length > 1
              },
            }}
            onClose={() => {
              closed = true
            }}
          />
        ),
        host,
      ),
    )
    const select = document.querySelector("dialog select")!
    select.value = "new"
    select.dispatchEvent(new Event("change", { bubbles: true }))
    const input = document.querySelector<HTMLInputElement>('input[name="folder-name"]')!
    input.value = "Research"
    input.dispatchEvent(new InputEvent("input", { bubbles: true }))
    const form = document.querySelector("dialog form")!
    const submit = () => form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }))
    submit()
    await tick()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Try again")
    expect(closed).toBe(false)
    submit()
    await tick()
    expect(created).toEqual(["Research"])
    expect(attempts).toEqual(["stored-folder", "stored-folder"])
    expect(closed).toBe(true)
  })

  it("renames a folder with its current name filled in", async () => {
    const host = document.createElement("div")
    document.body.appendChild(host)
    const renamed: string[] = []
    const dispose = web.render(
      () => (
        <dialog.NewFolderDialog
          title="Rename folder"
          submitLabel="Rename"
          initialName="Drafts"
          onCreate={async (name) => {
            renamed.push(name)
            return true
          }}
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
    await tick()
    expect(renamed).toEqual(["Reports"])
  })
})
