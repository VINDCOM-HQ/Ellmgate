import { describe, expect, it } from "bun:test"
import { dirname, join } from "node:path"
import { SOLID_SERVER_BUILD_FILTER, browserBuildForServerBuild } from "./solid-browser-resolution"

const solidRoot = dirname(Bun.resolveSync("solid-js/package.json", import.meta.dir))

describe("solid browser build resolution", () => {
  it("matches the solid server builds with posix separators", () => {
    expect(SOLID_SERVER_BUILD_FILTER.test("/repo/node_modules/solid-js/dist/server.js")).toBe(true)
    expect(SOLID_SERVER_BUILD_FILTER.test("/repo/node_modules/solid-js/web/dist/server.js")).toBe(true)
    expect(SOLID_SERVER_BUILD_FILTER.test("/repo/node_modules/solid-js/store/dist/server.js")).toBe(true)
  })

  it("matches the solid server builds with windows separators", () => {
    expect(SOLID_SERVER_BUILD_FILTER.test("D:\\repo\\node_modules\\solid-js\\dist\\server.js")).toBe(true)
    expect(SOLID_SERVER_BUILD_FILTER.test("D:\\repo\\node_modules\\solid-js\\web\\dist\\server.js")).toBe(true)
  })

  it("ignores other packages and builds", () => {
    expect(SOLID_SERVER_BUILD_FILTER.test("/repo/node_modules/solid-js/dist/solid.js")).toBe(false)
    expect(SOLID_SERVER_BUILD_FILTER.test("/repo/node_modules/not-solid-js/dist/server.js")).toBe(false)
  })

  it("maps each server build to the browser build declared by solid-js", () => {
    for (const subpath of ["", "web", "store"]) {
      const server = join(solidRoot, subpath, "dist", "server.js")
      const browser = browserBuildForServerBuild(server)
      expect(browser.startsWith(solidRoot)).toBe(true)
      expect(browser).not.toBe(server)
      expect(Bun.file(browser).size).toBeGreaterThan(0)
    }
  })

  it("rejects paths outside solid-js", () => {
    expect(() => browserBuildForServerBuild("/repo/node_modules/other/dist/server.js")).toThrow()
  })
})
