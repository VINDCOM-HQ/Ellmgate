import { describe, expect, test } from "bun:test"
import {
  PALETTE_COMMAND,
  buildUsage,
  captureKeybind,
  chordSignatures,
  collectEntries,
  conflictingTitles,
  hasAnyIds,
  hasOverrides,
  idsInSection,
  isClearingKey,
  nonEmptySections,
  searchEntries,
  sectionEntries,
  sectionLabelKey,
  sectionOf,
  resolveKeybind,
} from "./keybinds"

type Flags = Partial<Record<"ctrlKey" | "metaKey" | "altKey" | "shiftKey", boolean>>

const press = (value: string, flags: Flags = {}) => ({
  key: value,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...flags,
})

describe("sectionOf", () => {
  test("files commands under their prefix family", () => {
    expect(sectionOf(PALETTE_COMMAND)).toBe("general")
    expect(sectionOf("tools:servers")).toBe("modelAndAgent")
    expect(sectionOf("files:find")).toBe("navigation")
    expect(sectionOf("prompt:submit")).toBe("prompt")
    expect(sectionOf("chat:start")).toBe("session")
    expect(sectionOf("worktree:create")).toBe("general")
  })

  test("maps sections to their i18n keys", () => {
    expect(sectionLabelKey("modelAndAgent")).toBe("preferences.keys.section.modelAndAgent")
  })
})

describe("collectEntries", () => {
  test("keeps the palette first, lets live titles win and appends unknown overrides", () => {
    const entries = collectEntries({
      paletteTitle: "Palette",
      sources: [
        [
          { id: "chat:start", title: "New (catalog)" },
          { id: "featured:x", title: "hidden" },
        ],
        [{ id: "chat:start", title: "New session" }],
      ],
      overrides: { "custom.thing": "mod+k", "chat:start": "mod+n", ignored: undefined },
    })
    expect(entries).toEqual([
      { id: PALETTE_COMMAND, title: "Palette", section: "general" },
      { id: "chat:start", title: "New session", section: "session" },
      { id: "custom.thing", title: "custom.thing", section: "general" },
    ])
  })
})

describe("sectionEntries and searchEntries", () => {
  const entries = [
    { id: "b", title: "Bravo", section: "general" as const },
    { id: "a", title: "Alpha", section: "general" as const },
    { id: "prompt.x", title: "Prompt", section: "prompt" as const },
  ]

  test("sorts each section alphabetically by title in a fixed section order", () => {
    const sections = sectionEntries(entries)
    expect(sections.find((group) => group.section === "general")?.ids).toEqual(["a", "b"])
    expect(sections.find((group) => group.section === "prompt")?.ids).toEqual(["prompt.x"])
    expect(sections.map((group) => group.section)).toEqual([
      "general",
      "session",
      "navigation",
      "modelAndAgent",
      "prompt",
    ])
  })

  test("filters by title or keybind and reports when nothing matched", () => {
    const byTitle = searchEntries(entries, "brav", () => "")
    expect(byTitle.flatMap((group) => group.ids)).toEqual(["b"])
    const byKeybind = searchEntries(entries, "ctrl", (id) => (id === "prompt.x" ? "Ctrl+J" : ""))
    expect(byKeybind.flatMap((group) => group.ids)).toEqual(["prompt.x"])
    expect(hasAnyIds(searchEntries(entries, "zzzz", () => ""))).toBe(false)
  })

  test("blank queries fall back to the sorted listing", () => {
    expect(searchEntries(entries, "   ", () => "")).toEqual(sectionEntries(entries))
  })

  test("names only the sections that hold a shortcut, in section order", () => {
    expect(nonEmptySections(sectionEntries(entries))).toEqual(["general", "prompt"])
    expect(nonEmptySections(searchEntries(entries, "zzzz", () => ""))).toEqual([])
  })

  test("reads the ids of one section and nothing for an empty or missing one", () => {
    const sections = sectionEntries(entries)
    expect(idsInSection(sections, "general")).toEqual(["a", "b"])
    expect(idsInSection(sections, "session")).toEqual([])
    expect(idsInSection([], "prompt")).toEqual([])
  })
})

describe("hasOverrides", () => {
  test("only counts string overrides", () => {
    expect(hasOverrides(undefined)).toBe(false)
    expect(hasOverrides({ a: undefined })).toBe(false)
    expect(hasOverrides({ a: "none" })).toBe(true)
  })
})

describe("captureKeybind", () => {
  test("ignores bare modifiers", () => {
    expect(captureKeybind(press("Shift", { shiftKey: true }), false)).toBeUndefined()
  })

  test("uses mod for the platform primary modifier", () => {
    expect(captureKeybind(press("K", { ctrlKey: true, shiftKey: true }), false)).toBe("mod+shift+k")
    expect(captureKeybind(press("k", { metaKey: true }), true)).toBe("mod+k")
  })

  test("records the secondary modifier explicitly", () => {
    expect(captureKeybind(press("k", { ctrlKey: true }), true)).toBe("ctrl+k")
    expect(captureKeybind(press("k", { metaKey: true, altKey: true }), false)).toBe("meta+alt+k")
  })

  test("names punctuation keys", () => {
    expect(captureKeybind(press(",", { ctrlKey: true }), false)).toBe("mod+comma")
    expect(captureKeybind(press(" "), false)).toBe("space")
    expect(captureKeybind(press("+"), false)).toBe("plus")
  })
})

describe("isClearingKey", () => {
  test("accepts bare backspace and delete only", () => {
    expect(isClearingKey(press("Backspace"))).toBe(true)
    expect(isClearingKey(press("Delete"))).toBe(true)
    expect(isClearingKey(press("Backspace", { ctrlKey: true }))).toBe(false)
    expect(isClearingKey(press("x"))).toBe(false)
  })
})

describe("conflicts", () => {
  const chord = (flags: Partial<Record<"ctrl" | "meta" | "shift" | "alt", boolean>>, value: string) => ({
    key: value,
    ctrl: false,
    meta: false,
    shift: false,
    alt: false,
    ...flags,
  })

  test("signatures list modifiers in a stable order and skip empty chords", () => {
    expect(chordSignatures([chord({ shift: true, ctrl: true }, "p"), chord({}, "")])).toEqual(["ctrl+shift+p"])
  })

  test("reports other commands that hold the same signature", () => {
    const usage = buildUsage([
      { entry: { id: "one", title: "One" }, signatures: ["ctrl+k"] },
      { entry: { id: "two", title: "Two" }, signatures: ["ctrl+k", "alt+x"] },
    ])
    expect(conflictingTitles(usage, ["ctrl+k"], "one")).toEqual(["Two"])
    expect(conflictingTitles(usage, ["alt+x"], "two")).toEqual([])
    expect(conflictingTitles(usage, ["ctrl+q"], "one")).toEqual([])
  })
})

describe("resolveKeybind", () => {
  test("the palette falls back to its default chord", () => {
    expect(resolveKeybind({ id: "palette:show", custom: undefined, live: "x", catalog: "y" })).toBe("mod+shift+p")
    expect(resolveKeybind({ id: "palette:show", custom: "mod+k", live: "x", catalog: "y" })).toBe("mod+k")
  })

  test("a custom binding wins, even when it is none", () => {
    expect(resolveKeybind({ id: "a", custom: "none", live: "x", catalog: "y" })).toBe("none")
  })

  test("otherwise the live option, then the catalog entry", () => {
    expect(resolveKeybind({ id: "a", custom: undefined, live: "x", catalog: "y" })).toBe("x")
    expect(resolveKeybind({ id: "a", custom: undefined, live: "", catalog: "y" })).toBe("y")
    expect(resolveKeybind({ id: "a", custom: undefined, live: undefined, catalog: undefined })).toBeUndefined()
  })
})
