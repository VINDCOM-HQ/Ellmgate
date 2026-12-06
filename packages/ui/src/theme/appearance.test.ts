import { describe, expect, it } from "bun:test"
import {
  APPEARANCE_STORAGE_KEY,
  DEFAULT_APPEARANCE,
  applyAppearance,
  parseAppearance,
  readAppearance,
  resolveMode,
  writeAppearance,
  type AppearanceTarget,
} from "./appearance"

function memoryStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  }
}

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

describe("parseAppearance", () => {
  it("reads a saved scheme and palette", () => {
    expect(parseAppearance('{"scheme":"dark","palette":"amber"}')).toEqual({ scheme: "dark", palette: "amber" })
  })

  it("falls back per field when a value is unknown", () => {
    expect(parseAppearance('{"scheme":"sepia","palette":"aqua"}')).toEqual({ scheme: "system", palette: "aqua" })
    expect(parseAppearance('{"scheme":"light","palette":"oc-1"}')).toEqual({ scheme: "light", palette: "dusk" })
  })

  it("rejects missing, malformed and non-object values", () => {
    expect(parseAppearance(null)).toBeUndefined()
    expect(parseAppearance("{not json")).toBeUndefined()
    expect(parseAppearance("42")).toBeUndefined()
    expect(parseAppearance("null")).toBeUndefined()
  })
})

describe("readAppearance", () => {
  it("returns the default without storage", () => {
    expect(readAppearance(undefined)).toEqual(DEFAULT_APPEARANCE)
  })

  it("reads the saved appearance", () => {
    const store = memoryStore({ [APPEARANCE_STORAGE_KEY]: '{"scheme":"light","palette":"contrast"}' })
    expect(readAppearance(store)).toEqual({ scheme: "light", palette: "contrast" })
  })

  it("returns the default when storage throws", () => {
    const store = {
      getItem: () => {
        throw new Error("blocked")
      },
      setItem: () => undefined,
      removeItem: () => undefined,
    }
    expect(readAppearance(store)).toEqual(DEFAULT_APPEARANCE)
  })
})

describe("writeAppearance", () => {
  it("saves the appearance", () => {
    const store = memoryStore({})
    writeAppearance(store, { scheme: "dark", palette: "aqua" })
    expect(store.data.get(APPEARANCE_STORAGE_KEY)).toBe('{"scheme":"dark","palette":"aqua"}')
  })

  it("ignores storage that refuses writes", () => {
    const store = {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota")
      },
      removeItem: () => undefined,
    }
    expect(() => writeAppearance(store, DEFAULT_APPEARANCE)).not.toThrow()
  })
})

describe("resolveMode", () => {
  it("follows the system only for the system scheme", () => {
    expect(resolveMode("system", true)).toBe("dark")
    expect(resolveMode("system", false)).toBe("light")
    expect(resolveMode("light", true)).toBe("light")
    expect(resolveMode("dark", false)).toBe("dark")
  })
})

describe("applyAppearance", () => {
  it("marks the root for dark mode and the chosen palette", () => {
    const { target, classes } = fakeRoot()
    applyAppearance(target, "dark", "amber")
    expect(classes.has("dark")).toBe(true)
    expect(target.dataset).toEqual({ theme: "dark", colorScheme: "dark", palette: "amber" })
    expect(target.style.colorScheme).toBe("dark")

    applyAppearance(target, "light", "dusk")
    expect(classes.has("dark")).toBe(false)
    expect(target.dataset.theme).toBe("light")
  })
})
