import { describe, expect, it } from "bun:test"
import { Glob } from "bun"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { PALETTES } from "./appearance"

const sourceRoot = join(import.meta.dir, "..")
const read = (path: string) => readFileSync(join(sourceRoot, path), "utf8")
const stylesheets = [...new Glob("**/*.css").scanSync(sourceRoot)].map((path) => ({ path, css: read(path) }))

const roles = read("theme/roles.css")
const brand = read("styles/brand-tokens.css")
const tailwindColours = read("styles/tailwind/role-colors.css")

const declaredIn = (css: string) => [...css.matchAll(/--([a-z0-9-]+)\s*:/g)].map((m) => m[1] ?? "")
const bareReferencesIn = (css: string) => [...css.matchAll(/var\(--([a-z0-9-]+)\s*\)/g)].map((m) => m[1] ?? "")

const KOBALTE_RUNTIME = /^kb-/
const RETIRED_ALIAS =
  /--(surface|syntax|button)-|--icon-(?!box\b)|--text-(weak|weaker|strong|invert|interactive|on-|diff|mix)|--border-(base|weak|weaker|critical|interactive|selected|hover|active|focus|disabled|success|warning|strong-base)\b|--color-((surface|icon|text|syntax|background)-|input-base|border-(base|weak|critical|interactive|hover|info|warning|strong-base)\b)/

describe("Ellmgate role tokens", () => {
  const roleAndBrand = new Set([...declaredIn(roles), ...declaredIn(brand)])

  it("builds every role and tailwind colour from role or brand tokens", () => {
    const unresolved = [...bareReferencesIn(roles), ...bareReferencesIn(tailwindColours)].filter(
      (name) => !roleAndBrand.has(name),
    )
    expect(unresolved).toEqual([])
  })

  it("leaves no custom property undefined across the ui stylesheets", () => {
    const everyDeclared = new Set(stylesheets.flatMap(({ css }) => declaredIn(css)))
    const undefinedRefs = stylesheets.flatMap(({ path, css }) =>
      bareReferencesIn(css)
        .filter((name) => !everyDeclared.has(name) && !KOBALTE_RUNTIME.test(name))
        .map((name) => `${path}: --${name}`),
    )
    expect(undefinedRefs).toEqual([])
  })

  it("keeps the retired alias vocabulary out of every stylesheet", () => {
    const offenders = stylesheets.filter(({ css }) => RETIRED_ALIAS.test(css)).map(({ path }) => path)
    expect(offenders).toEqual([])
  })

  it("defines an override block for every palette except the default", () => {
    for (const palette of PALETTES.filter((p) => p !== "dusk")) {
      expect(roles).toContain(`:root[data-palette="${palette}"]`)
      expect(roles).toContain(`:root.dark[data-palette="${palette}"]`)
    }
  })

  it("carries no retired palette scales", () => {
    for (const css of [roles, tailwindColours]) {
      expect(css).not.toMatch(/--(smoke|cobalt|yuzu|apple|solaris|ember|lilac|ink|mint)-(light|dark)/)
    }
  })

  it("maps tailwind colours only through the single role palette block", () => {
    expect(tailwindColours.match(/@theme\b/g)).toHaveLength(1)
    expect(tailwindColours).toContain("--color-*: initial;")
  })
})
