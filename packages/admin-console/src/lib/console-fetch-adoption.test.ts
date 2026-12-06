import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { basename, join, relative, sep } from "node:path"

const SRC_DIR = join(import.meta.dir, "..")
const CLIENT_LAYER = new Set(["lib/console-fetch.ts"])
const SERVER_ONLY_LIB = new Set(["lib/version-checker.ts"])
const RAW_FETCH = /(?<![\w.$])fetch\(/
const HAND_SET_CSRF = /x-csrf-token/i

function isServerFile(path: string): boolean {
  const name = basename(path)
  return (
    path.split("/").includes("server") ||
    path.split("/").includes("e2e") ||
    name === "+server.ts" ||
    name.startsWith("hooks.") ||
    /\.(server|test|test-support|e2e)\.ts$/.test(name)
  )
}

function browserFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) return browserFiles(full)
    const path = relative(SRC_DIR, full).split(sep).join("/")
    if (!/\.(svelte|ts)$/.test(entry.name) || isServerFile(path) || SERVER_ONLY_LIB.has(path)) return []
    return [path]
  })
}

const files = browserFiles(SRC_DIR).map((path) => ({ path, source: readFileSync(join(SRC_DIR, path), "utf8") }))

describe("console browser client layer", () => {
  it("finds the browser sources it guards", () => {
    expect(files.some((file) => file.path === "routes/+layout.svelte")).toBe(true)
    expect(files.length).toBeGreaterThan(100)
  })

  it("sends every browser request through consoleFetch", () => {
    const raw = files.filter((file) => !CLIENT_LAYER.has(file.path) && RAW_FETCH.test(file.source))
    expect(raw.map((file) => file.path)).toEqual([])
  })

  it("leaves the CSRF header to consoleFetch", () => {
    const handSet = files.filter((file) => !CLIENT_LAYER.has(file.path) && HAND_SET_CSRF.test(file.source))
    expect(handSet.map((file) => file.path)).toEqual([])
  })

  it("keeps the server-only library files out of the browser bundle", () => {
    const importers = files.filter((file) => /version-checker/.test(file.source))
    expect(importers.map((file) => file.path)).toEqual([])
  })

  it("never replaces window.fetch", () => {
    const patched = files.filter((file) => /window\.fetch\s*=/.test(file.source))
    expect(patched.map((file) => file.path)).toEqual([])
  })
})
