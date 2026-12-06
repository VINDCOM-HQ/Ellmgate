import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { ROUTES_ROOT, routeInventory } from "./console-route-inventory.test-support"

const DIRECTORIES = ["api/v1/roles/", "api/v1/users/"]

function getHandler(text: string): string | null {
  const start = text.search(/^export const GET\b/m)
  if (start < 0) return null
  const rest = text.slice(start + 1)
  const next = rest.search(/^export const (?:POST|PUT|PATCH|DELETE|HEAD)\b/m)
  return next < 0 ? text.slice(start) : text.slice(start, start + 1 + next)
}

describe("role and user directory reads", () => {
  it("answer with Cache-Control: no-store", () => {
    const files = routeInventory()
      .map((gate) => gate.file)
      .filter((file) => DIRECTORIES.some((prefix) => file.startsWith(prefix)) && file.endsWith("+server.ts"))
    const cacheable = files.filter((file) => {
      const handler = getHandler(readFileSync(join(ROUTES_ROOT, file), "utf8"))
      return handler !== null && !/no-store|NO_STORE|pageResponse\(/.test(handler)
    })
    expect(files.length).toBeGreaterThan(5)
    expect(cacheable).toEqual([])
  })
})
