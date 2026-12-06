import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { DEFAULT_KEYBINDS } from "./default-keybinds"
import { chordSignature, parseKeybind } from "./keybind"

const SRC_ROOT = join(import.meta.dir, "..", "..")

const UNRENDERED_PANEL_COMMANDS = ["files:tree", "chat:review", "tabs:close", "selection:to-context"] as const

function holdersBySignature(mac: boolean) {
  return Object.entries(DEFAULT_KEYBINDS).reduce((holders, [id, config]) => {
    parseKeybind(config, mac)
      .map(chordSignature)
      .forEach((signature) => holders.set(signature, [...(holders.get(signature) ?? []), id]))
    return holders
  }, new Map<string, string[]>())
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    const isSource = /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)
    return isSource ? [path] : []
  })
}

describe("default keybinds", () => {
  for (const mac of [false, true]) {
    test(`no two commands share a default chord (${mac ? "macOS" : "Windows and Linux"})`, () => {
      const clashes = [...holdersBySignature(mac)].filter(([, ids]) => ids.length > 1)
      expect(clashes).toEqual([])
    })
  }

  test("every default parses to a chord with a key", () => {
    Object.values(DEFAULT_KEYBINDS).forEach((config) => {
      const chords = parseKeybind(config, false)
      expect(chords.length).toBeGreaterThan(0)
      chords.forEach((chord) => expect(chord.key.length).toBeGreaterThan(0))
    })
  })

  test("the formerly shared chords now belong to one command each", () => {
    expect(DEFAULT_KEYBINDS["chat:start"]).toBe("mod+shift+s")
    expect(DEFAULT_KEYBINDS["look:next-mode"]).not.toBe("mod+shift+s")
  })

  test("binds no shortcut to a panel the chat page never renders", () => {
    const bound: readonly string[] = Object.keys(DEFAULT_KEYBINDS)
    UNRENDERED_PANEL_COMMANDS.forEach((id) => expect(bound).not.toContain(id))
  })

  test("registers no command or palette entry for a panel the chat page never renders", () => {
    const registering = sourceFiles(SRC_ROOT).filter((path) => {
      const text = readFileSync(path, "utf8")
      return UNRENDERED_PANEL_COMMANDS.some((id) => text.includes(`"${id}"`))
    })
    expect(registering).toEqual([])
  })

  test("commands take their default chord from the catalogue, not an inline literal", () => {
    const inline = sourceFiles(SRC_ROOT).filter((path) => /\bkeybind:\s*["'`]/.test(readFileSync(path, "utf8")))
    expect(inline).toEqual([])
  })
})
