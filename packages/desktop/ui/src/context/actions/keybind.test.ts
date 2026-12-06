import { describe, expect, test } from "bun:test"
import { chordSignature, eventKeyName, eventSignature, formatKeybind, parseKeybind } from "./keybind"

describe("formatKeybind", () => {
  test("joins words with plus outside mac", () => {
    expect(formatKeybind("ctrl+shift+p", false)).toBe("Ctrl+Shift+P")
    expect(formatKeybind("alt+escape", false)).toBe("Alt+Escape")
    expect(formatKeybind("ctrl+comma", false)).toBe("Ctrl+,")
  })

  test("uses glyphs without separators on mac", () => {
    expect(formatKeybind("mod+shift+p", true)).toBe("⇧⌘P")
    expect(formatKeybind("ctrl+alt+space", true)).toBe("⌃⌥Space")
  })

  test("formats only the first chord", () => {
    expect(formatKeybind("ctrl+a, ctrl+b", false)).toBe("Ctrl+A")
  })
})

describe("signatures", () => {
  test("event and parsed chord signatures agree", () => {
    const [chord] = parseKeybind("ctrl+shift+comma", false)
    const event = new KeyboardEvent("keydown", { key: ",", ctrlKey: true, shiftKey: true })
    expect(eventSignature(event)).toBe(chordSignature(chord!))
  })

  test("eventKeyName names punctuation and lowercases letters", () => {
    expect(eventKeyName(" ")).toBe("space")
    expect(eventKeyName("+")).toBe("plus")
    expect(eventKeyName("K")).toBe("k")
  })
})
