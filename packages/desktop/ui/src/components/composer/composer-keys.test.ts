import { beforeEach, describe, expect, it } from "bun:test"
import type { DraftParts } from "@/context/composer/draft-model"
import { createComposerKeydown, type ComposerKeyDeps } from "./composer-keys"

type Calls = { mode: string[]; popover: (string | null)[]; accepted: number; navigated: string[]; aborted: number }

function harness(overrides: Partial<ComposerKeyDeps> = {}) {
  const editor = document.createElement("div")
  editor.contentEditable = "true"
  document.body.replaceChildren(editor)
  const calls: Calls = { mode: [], popover: [], accepted: 0, navigated: [], aborted: 0 }
  const deps: ComposerKeyDeps = {
    editor: () => editor,
    mode: () => "normal",
    setMode: (mode) => calls.mode.push(mode),
    popover: () => null,
    setPopover: (value) => calls.popover.push(value),
    composing: () => false,
    working: () => false,
    current: (): DraftParts => [],
    browsingHistory: () => false,
    toggleDictation: () => undefined,
    insertNewline: () => undefined,
    acceptPopover: () => {
      calls.accepted += 1
    },
    popoverKey: (event) => calls.navigated.push(event.key),
    stepHistory: () => false,
    abort: () => {
      calls.aborted += 1
    },
    submit: () => undefined,
    ...overrides,
  }
  return { editor, calls, keydown: createComposerKeydown(deps) }
}

const press = (key: string, init: KeyboardEventInit = {}) =>
  new KeyboardEvent("keydown", { key, cancelable: true, ...init })

describe("createComposerKeydown", () => {
  beforeEach(() => document.getSelection()?.removeAllRanges())

  it("leaves shell mode on Escape", () => {
    const { calls, keydown } = harness({ mode: () => "shell" })
    const event = press("Escape")
    keydown(event)
    expect(calls.mode).toEqual(["normal"])
    expect(event.defaultPrevented).toBe(true)
  })

  it("leaves shell mode on Backspace at the start of an empty prompt", () => {
    const { editor, calls, keydown } = harness({ mode: () => "shell" })
    document.getSelection()?.collapse(editor, 0)
    keydown(press("Backspace"))
    expect(calls.mode).toEqual(["normal"])
  })

  it("stays in shell mode on Backspace when the caret is outside the editor", () => {
    const { calls, keydown } = harness({ mode: () => "shell" })
    const event = press("Backspace")
    keydown(event)
    expect(calls.mode).toEqual([])
    expect(event.defaultPrevented).toBe(false)
  })

  it("accepts the open popover on Tab", () => {
    const { calls, keydown } = harness({ popover: () => "at" })
    const event = press("Tab")
    keydown(event)
    expect(calls.accepted).toBe(1)
    expect(event.defaultPrevented).toBe(true)
  })

  it("routes arrows and Ctrl+N to the popover", () => {
    const { calls, keydown } = harness({ popover: () => "slash" })
    keydown(press("ArrowDown"))
    keydown(press("n", { ctrlKey: true }))
    expect(calls.navigated).toEqual(["ArrowDown", "n"])
  })

  it("moves the caret before a placeholder run on Backspace", () => {
    const { editor, keydown } = harness()
    const placeholder = document.createTextNode("​")
    editor.append(placeholder)
    document.getSelection()?.collapse(placeholder, 1)
    keydown(press("Backspace"))
    const selection = document.getSelection()
    expect(selection?.anchorNode).toBe(placeholder)
    expect(selection?.anchorOffset).toBe(0)
  })

  it("closes the popover before aborting on Ctrl+G", () => {
    const withPopover = harness({ popover: () => "at", working: () => true })
    withPopover.keydown(press("g", { ctrlKey: true, code: "KeyG" }))
    expect(withPopover.calls.popover).toEqual([null])
    expect(withPopover.calls.aborted).toBe(0)
    const working = harness({ working: () => true })
    working.keydown(press("g", { ctrlKey: true, code: "KeyG" }))
    expect(working.calls.aborted).toBe(1)
  })
})
