import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { runInNewContext } from "node:vm"
import { applyAppearance, readAppearance, resolveMode, type AppearanceTarget } from "@ellmgate-ai/ui/theme"

const script = readFileSync(join(import.meta.dir, "../public/appearance-preload.js"), "utf8")

function fakeRoot() {
  const classes = new Set<string>()
  const target: AppearanceTarget = {
    classList: {
      toggle: (name: string, force?: boolean) => {
        const on = force ?? !classes.has(name)
        if (on) classes.add(name)
        else classes.delete(name)
        return on
      },
    },
    dataset: {},
    style: { colorScheme: "" },
  }
  return { target, classes }
}

function memoryStore(initial: Record<string, string>) {
  const data = new Map(Object.entries(initial))
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  }
}

function runPreload(stored: Record<string, string>, systemDark: boolean) {
  const root = fakeRoot()
  runInNewContext(script, {
    localStorage: memoryStore(stored),
    window: { matchMedia: () => ({ matches: systemDark }) },
    document: { documentElement: root.target },
  })
  return root
}

function runProvider(stored: Record<string, string>, systemDark: boolean) {
  const root = fakeRoot()
  const appearance = readAppearance(memoryStore(stored))
  applyAppearance(root.target, resolveMode(appearance.scheme, systemDark), appearance.palette)
  return root
}

const CASES: Array<[string, Record<string, string>, boolean]> = [
  ["nothing saved, light system", {}, false],
  ["nothing saved, dark system", {}, true],
  ["saved dark amber", { "ellmgate-appearance": '{"scheme":"dark","palette":"amber"}' }, false],
  ["saved system contrast", { "ellmgate-appearance": '{"scheme":"system","palette":"contrast"}' }, true],
  ["unknown values", { "ellmgate-appearance": '{"scheme":"sepia","palette":"oc-1"}' }, true],
  ["malformed value", { "ellmgate-appearance": "{oops" }, false],
  ["array value", { "ellmgate-appearance": "[]" }, true],
]

describe("appearance preload", () => {
  for (const [name, stored, systemDark] of CASES) {
    test(`paints what the provider will apply: ${name}`, () => {
      const preload = runPreload(stored, systemDark)
      const provider = runProvider(stored, systemDark)
      expect(preload.target.dataset).toEqual(provider.target.dataset)
      expect([...preload.classes]).toEqual([...provider.classes])
      expect(preload.target.style.colorScheme).toBe(provider.target.style.colorScheme)
    })
  }
})
