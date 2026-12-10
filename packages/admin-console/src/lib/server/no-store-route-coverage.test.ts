import { describe, expect, it } from "bun:test"
import { readdirSync, statSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { isGuardedPath, requiresNoStore } from "#lib/server/request-path.ts"

const ROUTES_DIR = join(import.meta.dir, "../../routes")
const SERVED_ROOTS = ["api", "internal"]
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]

function serverFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return serverFiles(path)
    return name === "+server.ts" ? [path] : []
  })
}

function pathnameOf(file: string): string {
  const segments = relative(ROUTES_DIR, file).split(sep).slice(0, -1)
  const served = segments
    .filter((segment) => !(segment.startsWith("(") && segment.endsWith(")")))
    .map((segment) => (segment.startsWith("[") ? "x0000000-0000-4000-8000-000000000000" : segment))
  return `/${served.join("/")}`
}

const routes = SERVED_ROOTS.flatMap((root) => serverFiles(join(ROUTES_DIR, root))).map(pathnameOf)

describe("authenticated API responses are never cached", () => {
  it("finds the API and internal routes", () => {
    expect(routes.length).toBeGreaterThan(100)
    expect(routes).toContain("/api/v1/policies/order")
  })

  it("marks every API and internal route as a guarded path, so the response hook sends no-store", () => {
    const unguarded = routes.filter((pathname) => !isGuardedPath(pathname))
    expect(unguarded).toEqual([])
  })

  it("requires no-store on a guarded path for every method, with or without a session cookie", () => {
    for (const method of METHODS) {
      expect(requiresNoStore({ guardedPath: true, method, hasSessionCookie: false })).toBe(true)
      expect(requiresNoStore({ guardedPath: true, method, hasSessionCookie: true })).toBe(true)
    }
  })

  it("requires no-store for a state change or a session request off the API paths", () => {
    expect(requiresNoStore({ guardedPath: false, method: "POST", hasSessionCookie: false })).toBe(true)
    expect(requiresNoStore({ guardedPath: false, method: "GET", hasSessionCookie: true })).toBe(true)
    expect(requiresNoStore({ guardedPath: false, method: "GET", hasSessionCookie: false })).toBe(false)
  })
})
