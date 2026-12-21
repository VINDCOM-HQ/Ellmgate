import { afterAll, beforeAll, expect, it } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { h, render } from "preact"
import { Composer, type ComposerProps } from "./composer"
import { initialState, reduce } from "./store"

beforeAll(() => GlobalRegistrator.register())
afterAll(async () => {
  render(null, document.body)
  await GlobalRegistrator.unregister()
})

it("the composer keeps its text picker and updates attachment controls when the agent changes", () => {
  let state = reduce(initialState, { kind: "host", message: {
    type: "agent.list.changed",
    agents: [
      { name: "text", isDefault: true, fileInput: { image: false, pdf: false } },
      { name: "vision", fileInput: { image: true, pdf: false } },
    ],
  } })
  const noop = () => undefined
  const props: Omit<ComposerProps, "state"> = {
    input: "Take a look", isShellMode: false, showJump: false, onJump: noop, onInput: noop, onKeyDown: noop,
    onSend: noop, onImprove: noop, onStop: noop, onRemoveContext: noop, onSelectAgent: noop, onAttach: noop,
    onRemoveAttachment: noop, onDropFiles: noop,
  }
  const show = () => render(h(Composer, { ...props, state }), document.body)
  const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  show()
  expect(button("Attach text files")).not.toBeNull()
  expect(button("Attach files")).toBeNull()

  state = reduce(state, { kind: "selectAgent", agent: "vision" })
  state = reduce(state, { kind: "addAttachments", attachments: [
    { fileName: "shot.png", mediaType: "image/png", dataUrl: "data:image/png;base64,iVBORw0KGgo=", size: 8 },
  ] })
  show()
  expect(button("Attach text files")).toBeNull()
  expect(button("Attach files")).not.toBeNull()
  expect(button("Send")?.disabled).toBe(false)

  state = reduce(state, { kind: "selectAgent", agent: "text" })
  show()
  expect(button("Attach text files")).not.toBeNull()
  expect(button("Remove shot.png")).not.toBeNull()
  expect(button("Send")?.disabled).toBe(true)
  expect(document.querySelector('[role="status"]')?.textContent).toContain("unsupported by this model")
})
