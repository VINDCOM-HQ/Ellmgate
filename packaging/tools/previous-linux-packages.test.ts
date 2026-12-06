import { describe, expect, it } from "bun:test"
import { readVersionFile, REPO_ROOT } from "@ellmgate-ai/script"
import { LEGACY_VERSION } from "./legacy-linux-package"
import { debFields, PACKAGES, SPLIT_DEB_VERSION } from "./linux-layout"
import { PREVIOUS_PRERELEASE, previousUnits, previousVersion } from "./previous-linux-packages"
import { debVersion } from "./versions"

const PATHS = {
  engine: "/b/engine",
  tui: "/b/tui",
  netproxy: "/b/netproxy",
  logdir: "/b/ellmgate-logdir",
  "selinux-module": "/b/ellmgate_logdir.pp",
  desktop: "/b/desktop",
}
const isDigit = (character: string | undefined) => character !== undefined && character >= "0" && character <= "9"

function order(character: string | undefined): number {
  if (character === undefined || isDigit(character)) return 0
  if (character === "~") return -1
  if (/[A-Za-z]/.test(character)) return character.charCodeAt(0)
  return character.charCodeAt(0) + 256
}

function compareFragment(left: string, right: string): number {
  const state = { a: 0, b: 0 }
  while (state.a < left.length || state.b < right.length) {
    while ((state.a < left.length && !isDigit(left[state.a])) || (state.b < right.length && !isDigit(right[state.b]))) {
      const difference = order(left[state.a]) - order(right[state.b])
      if (difference !== 0) return difference
      state.a += 1
      state.b += 1
    }
    while (left[state.a] === "0") state.a += 1
    while (right[state.b] === "0") state.b += 1
    const first = { difference: 0 }
    while (isDigit(left[state.a]) && isDigit(right[state.b])) {
      if (first.difference === 0) first.difference = left.charCodeAt(state.a) - right.charCodeAt(state.b)
      state.a += 1
      state.b += 1
    }
    if (isDigit(left[state.a])) return 1
    if (isDigit(right[state.b])) return -1
    if (first.difference !== 0) return first.difference
  }
  return 0
}

function splitRevision(version: string): readonly [string, string] {
  const dash = version.lastIndexOf("-")
  return dash < 0 ? [version, ""] : [version.slice(0, dash), version.slice(dash + 1)]
}

function compareDeb(left: string, right: string): number {
  const [leftUpstream, leftRevision] = splitRevision(left)
  const [rightUpstream, rightRevision] = splitRevision(right)
  return compareFragment(leftUpstream, rightUpstream) || compareFragment(leftRevision, rightRevision)
}

describe("Debian version order used by the tests", () => {
  it("matches dpkg for tilde, letters, numbers and revisions", () => {
    const ascending = ["0.0.1-1", "0.1.0~", "0.1.0~0-1", "0.1.0~0.1-1", "0.1.0~dev.1-1", "0.1.0~rc.2-1", "0.1.0-1"]
    for (const [index, version] of ascending.entries()) {
      const next = ascending[index + 1]
      if (next) expect(compareDeb(version, next)).toBeLessThan(0)
      if (next) expect(compareDeb(next, version)).toBeGreaterThan(0)
    }
    expect(compareDeb("0.1.0-1", "0.1.0-1")).toBe(0)
    expect(compareDeb("0.1.0+local-1", "0.1.0-1")).toBeGreaterThan(0)
    expect(compareDeb("0.10.0-1", "0.9.0-1")).toBeGreaterThan(0)
  })
})

describe("Breaks and Replaces of ellmgate-desktop", () => {
  it("name only the single ellmgate package from before the split, whatever the version built", () => {
    for (const version of ["0.1.0-1", "0.1.0~dev.1-1", "2.3.4-1"]) {
      const fields = Object.fromEntries(debFields("desktop", version))
      expect(fields.Breaks).toBe(`${PACKAGES.base.name} (<< ${SPLIT_DEB_VERSION})`)
      expect(fields.Replaces).toBe(`${PACKAGES.base.name} (<< ${SPLIT_DEB_VERSION})`)
      expect(fields.Depends).toStartWith(`${PACKAGES.base.name} (= ${version})`)
    }
  })

  it("cover the single-package fixture and leave every split release of this line alone", async () => {
    const { product } = await readVersionFile()
    expect(compareDeb(debVersion(LEGACY_VERSION), SPLIT_DEB_VERSION)).toBeLessThan(0)
    for (const version of [previousVersion(product), `${product}-dev.1`, `${product}-rc.1`, product]) {
      expect(compareDeb(debVersion(version), SPLIT_DEB_VERSION)).toBeGreaterThan(0)
    }
  })
})

describe("previous split packages fixture", () => {
  it("builds ellmgate and ellmgate-desktop one version below every build of the current line", async () => {
    const { product } = await readVersionFile()
    const previous = previousVersion(product)
    expect(PREVIOUS_PRERELEASE).toBe("0")
    expect(previous).toBe(`${product}-0`)
    for (const later of [`${product}-0.1`, `${product}-1`, `${product}-dev.1`, `${product}-rc.1`, product]) {
      expect(compareDeb(debVersion(previous), debVersion(later))).toBeLessThan(0)
    }
    expect(previousUnits(PATHS, REPO_ROOT).map((unit) => unit.identity.name)).toEqual([
      PACKAGES.base.name,
      PACKAGES.desktop.name,
    ])
  })
})
