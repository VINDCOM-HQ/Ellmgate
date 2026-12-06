import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { sidebarNav } from "#lib/sidebar-nav.ts"

const srcRoot = join(import.meta.dir, "../..")

function source(path: string): string {
  return readFileSync(join(srcRoot, path), "utf8")
}

describe("removed experimental settings", () => {
  test("agent config and bootstrap payloads no longer carry an experimental section", () => {
    for (const route of ["routes/api/v1/device/config/+server.ts", "routes/api/v1/device/bootstrap/+server.ts"]) {
      expect(source(route)).not.toContain("experimental")
    }
  })

  test("the page, API route and table schema are gone", () => {
    expect(existsSync(join(srcRoot, "routes/experimental"))).toBe(false)
    expect(existsSync(join(srcRoot, "routes/api/v1/experimental"))).toBe(false)
    expect(existsSync(join(srcRoot, "schema/experimental-config.sql.ts"))).toBe(false)
    expect(source("schema/index.ts")).not.toContain("experimental")
  })

  test("the sidebar no longer points at the page", () => {
    expect(sidebarNav.map((item) => item.href)).not.toContain("/experimental")
  })

  test("config versioning no longer reads the dropped table", () => {
    expect(source("lib/server/config-etag.ts")).not.toContain("experimental")
    expect(source("lib/server/config-version.ts")).not.toContain("experimental")
  })
})
