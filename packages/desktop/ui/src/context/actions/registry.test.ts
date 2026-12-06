import { describe, expect, test } from "bun:test"
import {
  actionId,
  buildKeymap,
  catalogEntry,
  findCommand,
  firstById,
  withSuggestions,
  type CommandOption,
} from "./registry"
import { chordSignature, parseKeybind } from "./keybind"

const option = (id: string, extra: Partial<CommandOption> = {}): CommandOption => ({ id, title: id, ...extra })

describe("command registry helpers", () => {
  test("actionId strips the featured prefix", () => {
    expect(actionId("featured:files:find")).toBe("files:find")
    expect(actionId("files:find")).toBe("files:find")
  })

  test("firstById keeps the first entry and lists duplicates", () => {
    const result = firstById([option("a", { title: "one" }), option("b"), option("a", { title: "two" })])
    expect(result.kept.map((x) => x.title)).toEqual(["one", "b"])
    expect(result.duplicates).toEqual(["a"])
  })

  test("withSuggestions promotes enabled suggested commands to the front", () => {
    const list = withSuggestions(
      [option("a", { suggested: true }), option("b", { suggested: true, disabled: true }), option("c")],
      "Suggested",
    )
    expect(list.map((x) => x.id)).toEqual(["featured:a", "a", "b", "c"])
    expect(list[0]?.category).toBe("Suggested")
  })

  test("buildKeymap skips suggested, disabled and unbound entries and keeps the first binding", () => {
    const first = option("first", { keybind: "ctrl+k" })
    const map = buildKeymap([
      option("featured:first", { keybind: "ctrl+k" }),
      option("off", { keybind: "ctrl+j", disabled: true }),
      first,
      option("second", { keybind: "ctrl+k, ctrl+l" }),
      option("none"),
    ])
    const signature = (text: string) => chordSignature(parseKeybind(text, false)[0]!)
    expect(map.get(signature("ctrl+k"))).toBe(first)
    expect(map.get(signature("ctrl+l"))?.id).toBe("second")
    expect(map.has(signature("ctrl+j"))).toBe(false)
  })

  test("findCommand matches plain or suggested ids", () => {
    const list = [option("featured:x"), option("y")]
    expect(findCommand(list, "x")?.id).toBe("featured:x")
    expect(findCommand(list, "y")?.id).toBe("y")
    expect(findCommand(list, "z")).toBeUndefined()
  })

  test("catalogEntry keeps display fields only", () => {
    expect(catalogEntry(option("a", { keybind: "ctrl+a", suggested: true, onSelect: () => {} }))).toEqual({
      title: "a",
      description: undefined,
      category: undefined,
      keybind: "ctrl+a",
      slash: undefined,
    })
  })
})

describe("keybind platform handling", () => {
  test("mod maps to meta on mac and ctrl elsewhere", () => {
    expect(parseKeybind("mod+k", true)[0]).toMatchObject({ meta: true, ctrl: false })
    expect(parseKeybind("mod+k", false)[0]).toMatchObject({ meta: false, ctrl: true })
  })
})
