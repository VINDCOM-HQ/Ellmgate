import { describe, expect, it } from "bun:test"
import { darkenForSignIn } from "../src/auth-appearance"

function fakeRoot() {
  const classes = new Set<string>()
  return {
    classes,
    target: {
      classList: {
        toggle: (name: string, force?: boolean) => {
          if (force) classes.add(name)
          else classes.delete(name)
          return !!force
        },
      },
      dataset: {} as DOMStringMap,
      style: { colorScheme: "" },
    },
  }
}

function storageWith(value: string | null) {
  return { getItem: () => value, setItem: () => undefined, removeItem: () => undefined }
}

describe("darkenForSignIn", () => {
  it("shows sign-in dark even when the person chose the light theme", () => {
    const root = fakeRoot()
    darkenForSignIn({
      root: root.target,
      storage: storageWith(JSON.stringify({ scheme: "light", palette: "dusk" })),
      prefersDark: () => false,
    })
    expect(root.classes.has("dark")).toBe(true)
    expect(root.target.dataset.theme).toBe("dark")
    expect(root.target.style.colorScheme).toBe("dark")
  })

  it("keeps the person's palette, so high contrast stays high contrast", () => {
    const root = fakeRoot()
    darkenForSignIn({
      root: root.target,
      storage: storageWith(JSON.stringify({ scheme: "light", palette: "contrast" })),
      prefersDark: () => false,
    })
    expect(root.target.dataset.palette).toBe("contrast")
  })

  it("gives the person's own theme back afterwards", () => {
    const root = fakeRoot()
    const restore = darkenForSignIn({
      root: root.target,
      storage: storageWith(JSON.stringify({ scheme: "light", palette: "aqua" })),
      prefersDark: () => true,
    })
    restore()
    expect(root.classes.has("dark")).toBe(false)
    expect(root.target.dataset.theme).toBe("light")
    expect(root.target.dataset.palette).toBe("aqua")
  })

  it("follows the system setting on restore when the person chose system", () => {
    const root = fakeRoot()
    const restore = darkenForSignIn({ root: root.target, storage: storageWith(null), prefersDark: () => false })
    restore()
    expect(root.target.dataset.theme).toBe("light")
  })

  it("still darkens when storage is unavailable", () => {
    const root = fakeRoot()
    darkenForSignIn({ root: root.target, storage: undefined, prefersDark: () => false })
    expect(root.target.dataset.theme).toBe("dark")
  })

  it("darkens a chosen light theme with the same palette", () => {
    const root = fakeRoot()
    const restore = darkenForSignIn({
      root: root.target,
      storage: storageWith(JSON.stringify({ theme: "amber-light", light: "amber-light", dark: "dusk-dark" })),
      prefersDark: () => true,
    })
    expect(root.target.dataset.theme).toBe("dark")
    expect(root.target.dataset.palette).toBe("amber")
    restore()
    expect(root.target.dataset.theme).toBe("light")
    expect(root.target.dataset.palette).toBe("amber")
  })

  it("restores the system's light or dark theme when the person follows the system", () => {
    const root = fakeRoot()
    const restore = darkenForSignIn({
      root: root.target,
      storage: storageWith(JSON.stringify({ theme: "system", light: "rose-light", dark: "aqua-dark" })),
      prefersDark: () => false,
    })
    expect(root.target.dataset.palette).toBe("rose")
    restore()
    expect(root.target.dataset.theme).toBe("light")
    expect(root.target.dataset.palette).toBe("rose")
  })
})
