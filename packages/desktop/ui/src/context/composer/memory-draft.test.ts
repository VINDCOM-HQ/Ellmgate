import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { BLANK_DRAFT, sameDraft, type DraftParts } from "./draft-model"
import { createMemoryDraft } from "./memory-draft"

const dictated: DraftParts = [{ type: "text", content: "television audio transcribed", start: 0, end: 28 }]

function mount() {
  return createRoot((dispose) => ({ draft: createMemoryDraft(), dispose }))
}

const storageKeys = () => Object.keys(localStorage)

describe("in-memory composer draft", () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => localStorage.clear())

  test("starts blank with no context items", () => {
    const { draft, dispose } = mount()
    expect(sameDraft(draft.current(), BLANK_DRAFT)).toBe(true)
    expect(draft.dirty()).toBe(false)
    expect(draft.items()).toEqual([])
    expect(draft.cursor()).toBeUndefined()
    dispose()
  })

  test("holds written text and context while it is alive", () => {
    const { draft, dispose } = mount()
    draft.write(dictated, 28)
    draft.addContext({ type: "file", path: "src/app.ts" })
    draft.addContext({ type: "file", path: "src/app.ts" })
    expect(draft.current()).toEqual(dictated)
    expect(draft.cursor()).toBe(28)
    expect(draft.dirty()).toBe(true)
    expect(draft.items().map((item) => item.path)).toEqual(["src/app.ts"])
    draft.removeContext(draft.items()[0].key)
    expect(draft.items()).toEqual([])
    dispose()
  })

  test("copies the written prompt instead of keeping the caller's array", () => {
    const { draft, dispose } = mount()
    const source: DraftParts = [{ type: "text", content: "hello", start: 0, end: 5 }]
    draft.write(source)
    expect(draft.current()).not.toBe(source)
    dispose()
  })

  test("clear returns to a blank prompt at cursor zero", () => {
    const { draft, dispose } = mount()
    draft.write(dictated, 28)
    draft.clear()
    expect(draft.dirty()).toBe(false)
    expect(draft.cursor()).toBe(0)
    dispose()
  })

  test("never writes the draft to persistent storage", () => {
    const before = storageKeys()
    const { draft, dispose } = mount()
    draft.write(dictated, 28)
    draft.addContext({ type: "file", path: "src/app.ts" })
    dispose()
    expect(storageKeys()).toEqual(before)
    expect(JSON.stringify(localStorage)).not.toContain("television audio")
  })

  test("a fresh draft for the same session starts blank", () => {
    const first = mount()
    first.draft.write(dictated, 28)
    first.dispose()
    const second = mount()
    expect(second.draft.dirty()).toBe(false)
    expect(second.draft.items()).toEqual([])
    second.dispose()
  })
})
