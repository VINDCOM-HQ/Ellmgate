import { describe, expect, it } from "bun:test"
import {
  APPEARANCE_STORAGE_KEY,
  DEFAULT_APPEARANCE,
  PALETTES,
  THEMES,
  THEME_CHOICES,
  applyAppearance,
  applyTheme,
  chooseTheme,
  counterpart,
  isLegacyAppearance,
  isThemeChoice,
  migrateLegacyAppearance,
  parseAppearance,
  readAppearance,
  resolveTheme,
  themeParts,
  upgradeStoredAppearance,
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

const throwingStore = {
  getItem: () => {
    throw new Error("blocked")
  },
  setItem: () => {
    throw new Error("quota")
  },
  removeItem: () => undefined,
}

describe("theme catalogue", () => {
  it("offers every palette once as a dark theme and once as a light theme", () => {
    expect(THEMES).toHaveLength(PALETTES.length * 2)
    expect(THEMES.slice(0, PALETTES.length).every((theme) => themeParts(theme).mode === "dark")).toBe(true)
    expect(THEMES.slice(PALETTES.length).every((theme) => themeParts(theme).mode === "light")).toBe(true)
    expect(new Set(THEMES).size).toBe(THEMES.length)
  })

  it("puts following the system first among the choices", () => {
    expect(THEME_CHOICES[0]).toBe("system")
    expect(THEME_CHOICES.slice(1)).toEqual([...THEMES])
  })

  it("splits a theme into its palette and mode", () => {
    expect(themeParts("contrast-light")).toEqual({ palette: "contrast", mode: "light" })
    expect(themeParts("aqua-dark")).toEqual({ palette: "aqua", mode: "dark" })
  })

  it("pairs each theme with the same palette in the other mode", () => {
    expect(counterpart("rose-dark")).toBe("rose-light")
    expect(counterpart("dusk-light")).toBe("dusk-dark")
  })

  it("accepts only known choices", () => {
    expect(isThemeChoice("system")).toBe(true)
    expect(isThemeChoice("amber-light")).toBe(true)
    expect(isThemeChoice("amber")).toBe(false)
    expect(isThemeChoice("sepia-dark")).toBe(false)
  })
})

describe("migrateLegacyAppearance", () => {
  it("keeps a saved light or dark mode as the matching theme", () => {
    for (const palette of PALETTES) {
      expect(migrateLegacyAppearance("light", palette)).toEqual({
        theme: `${palette}-light`,
        light: `${palette}-light`,
        dark: `${palette}-dark`,
      })
      expect(migrateLegacyAppearance("dark", palette)).toEqual({
        theme: `${palette}-dark`,
        light: `${palette}-light`,
        dark: `${palette}-dark`,
      })
    }
  })

  it("keeps following the system with the saved palette in both modes", () => {
    expect(migrateLegacyAppearance("system", "contrast")).toEqual({
      theme: "system",
      light: "contrast-light",
      dark: "contrast-dark",
    })
  })

  it("falls back per field when a legacy value is unknown", () => {
    expect(migrateLegacyAppearance("sepia", "aqua")).toEqual({
      theme: "system",
      light: "aqua-light",
      dark: "aqua-dark",
    })
    expect(migrateLegacyAppearance("dark", "oc-1")).toEqual({
      theme: "dusk-dark",
      light: "dusk-light",
      dark: "dusk-dark",
    })
  })

  it("resolves to the same mode and palette the old setting showed", () => {
    for (const palette of PALETTES) {
      for (const systemDark of [false, true]) {
        const before = { light: "light", dark: "dark", system: systemDark ? "dark" : "light" } as const
        for (const scheme of ["light", "dark", "system"] as const) {
          const theme = resolveTheme(migrateLegacyAppearance(scheme, palette), systemDark)
          expect(themeParts(theme)).toEqual({ palette, mode: before[scheme] })
        }
      }
    }
  })
})

describe("parseAppearance", () => {
  it("reads a saved theme with its light and dark choices", () => {
    expect(parseAppearance('{"theme":"amber-dark","light":"aqua-light","dark":"amber-dark"}')).toEqual({
      theme: "amber-dark",
      light: "aqua-light",
      dark: "amber-dark",
    })
  })

  it("migrates the old scheme and palette value", () => {
    expect(parseAppearance('{"scheme":"dark","palette":"amber"}')).toEqual({
      theme: "amber-dark",
      light: "amber-light",
      dark: "amber-dark",
    })
  })

  it("falls back per field when a saved value is unknown or in the wrong mode", () => {
    expect(parseAppearance('{"theme":"sepia","light":"rose-light","dark":"rose-light"}')).toEqual({
      theme: "system",
      light: "rose-light",
      dark: "dusk-dark",
    })
  })

  it("keeps the chosen theme's own mode slot in step with it", () => {
    expect(parseAppearance('{"theme":"aqua-dark","light":"dusk-light","dark":"rose-dark"}')).toEqual({
      theme: "aqua-dark",
      light: "dusk-light",
      dark: "aqua-dark",
    })
  })

  it("rejects missing, malformed and non-object values", () => {
    expect(parseAppearance(null)).toBeUndefined()
    expect(parseAppearance("{not json")).toBeUndefined()
    expect(parseAppearance("42")).toBeUndefined()
    expect(parseAppearance("null")).toBeUndefined()
    expect(parseAppearance("[]")).toBeUndefined()
  })
})

describe("chooseTheme", () => {
  it("remembers a picked theme as the light or dark choice for following the system", () => {
    const picked = chooseTheme(DEFAULT_APPEARANCE, "aqua-light")
    expect(picked).toEqual({ theme: "aqua-light", light: "aqua-light", dark: "dusk-dark" })
    const darker = chooseTheme(picked, "rose-dark")
    expect(darker).toEqual({ theme: "rose-dark", light: "aqua-light", dark: "rose-dark" })
    expect(chooseTheme(darker, "system")).toEqual({ theme: "system", light: "aqua-light", dark: "rose-dark" })
  })
})

describe("resolveTheme", () => {
  it("follows the system only when the choice is system", () => {
    const appearance = { theme: "system", light: "amber-light", dark: "indigo-dark" } as const
    expect(resolveTheme(appearance, true)).toBe("indigo-dark")
    expect(resolveTheme(appearance, false)).toBe("amber-light")
    expect(resolveTheme({ ...appearance, theme: "rose-light" }, true)).toBe("rose-light")
  })
})

describe("readAppearance", () => {
  it("returns the default without storage", () => {
    expect(readAppearance(undefined)).toEqual(DEFAULT_APPEARANCE)
  })

  it("reads the saved appearance", () => {
    const store = memoryStore({ [APPEARANCE_STORAGE_KEY]: '{"theme":"contrast-light"}' })
    expect(readAppearance(store)).toEqual({ theme: "contrast-light", light: "contrast-light", dark: "dusk-dark" })
  })

  it("returns the default when storage throws", () => {
    expect(readAppearance(throwingStore)).toEqual(DEFAULT_APPEARANCE)
  })
})

describe("writeAppearance", () => {
  it("saves the appearance", () => {
    const store = memoryStore({})
    writeAppearance(store, { theme: "aqua-dark", light: "dusk-light", dark: "aqua-dark" })
    expect(store.data.get(APPEARANCE_STORAGE_KEY)).toBe('{"theme":"aqua-dark","light":"dusk-light","dark":"aqua-dark"}')
  })

  it("ignores storage that refuses writes", () => {
    expect(() => writeAppearance(throwingStore, DEFAULT_APPEARANCE)).not.toThrow()
  })
})

describe("upgradeStoredAppearance", () => {
  it("rewrites an old scheme and palette value as the new theme value", () => {
    const store = memoryStore({ [APPEARANCE_STORAGE_KEY]: '{"scheme":"light","palette":"rose"}' })
    expect(isLegacyAppearance(store.getItem(APPEARANCE_STORAGE_KEY))).toBe(true)
    upgradeStoredAppearance(store)
    expect(JSON.parse(store.data.get(APPEARANCE_STORAGE_KEY) ?? "null")).toEqual({
      theme: "rose-light",
      light: "rose-light",
      dark: "rose-dark",
    })
    expect(isLegacyAppearance(store.getItem(APPEARANCE_STORAGE_KEY))).toBe(false)
  })

  it("leaves new, missing and unreadable values alone", () => {
    const current = '{"theme":"system","light":"dusk-light","dark":"dusk-dark"}'
    const store = memoryStore({ [APPEARANCE_STORAGE_KEY]: current })
    upgradeStoredAppearance(store)
    expect(store.data.get(APPEARANCE_STORAGE_KEY)).toBe(current)
    const empty = memoryStore({})
    upgradeStoredAppearance(empty)
    expect(empty.data.size).toBe(0)
    const broken = memoryStore({ [APPEARANCE_STORAGE_KEY]: "{oops" })
    upgradeStoredAppearance(broken)
    expect(broken.data.get(APPEARANCE_STORAGE_KEY)).toBe("{oops")
    expect(() => upgradeStoredAppearance(throwingStore)).not.toThrow()
    expect(() => upgradeStoredAppearance(undefined)).not.toThrow()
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

  it("applies a theme by its palette and mode", () => {
    const { target, classes } = fakeRoot()
    applyTheme(target, "indigo-light")
    expect(classes.has("dark")).toBe(false)
    expect(target.dataset).toEqual({ theme: "light", colorScheme: "light", palette: "indigo" })
  })
})
