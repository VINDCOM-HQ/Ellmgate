import { afterEach, describe, expect, it } from "bun:test"
import os from "node:os"
import path from "node:path"
import { ManagedPaths } from "./managed-paths"
import { setManagedPathsForTests } from "../testing/seams"

afterEach(() => {
  setManagedPathsForTests(undefined)
})

describe("ManagedPaths.userRootFor", () => {
  it("puts the macOS user root in Application Support", () => {
    expect(ManagedPaths.userRootFor("/Users/a", "darwin")).toBe("/Users/a/Library/Application Support/ellmgate")
  })

  it("puts the Linux user root in the XDG data folder under the account home", () => {
    expect(ManagedPaths.userRootFor("/home/a", "linux")).toBe("/home/a/.local/share/ellmgate")
  })

  it("keeps the Windows user root in Local AppData", () => {
    expect(ManagedPaths.userRootFor("C:\\Users\\a", "win32")).toBe("C:\\Users\\a\\AppData\\Local\\Ellmgate")
  })

  it("never uses the old Linux config folder", () => {
    expect(ManagedPaths.userRootFor("/home/a", "linux")).not.toContain(".config")
  })
})

describe("ManagedPaths.userLayout", () => {
  it("names every subfolder of the user root", () => {
    const layout = ManagedPaths.userLayout("/home/a/.local/share/ellmgate", "linux")
    expect(layout).toEqual({
      root: "/home/a/.local/share/ellmgate",
      storage: "/home/a/.local/share/ellmgate/storage",
      secure: "/home/a/.local/share/ellmgate/secure",
      state: "/home/a/.local/share/ellmgate/state",
      logs: "/home/a/.local/share/ellmgate/logs",
      cache: "/home/a/.local/share/ellmgate/cache",
      prefs: "/home/a/.local/share/ellmgate/prefs",
      tmp: "/home/a/.local/share/ellmgate/tmp",
      managed: "/home/a/.local/share/ellmgate/managed",
      sandboxScratch: "/home/a/.local/share/ellmgate/managed-sandbox",
    })
  })

  it("joins Windows subfolders with backslashes", () => {
    const layout = ManagedPaths.userLayout("C:\\Users\\a\\AppData\\Local\\Ellmgate", "win32")
    expect(layout.state).toBe("C:\\Users\\a\\AppData\\Local\\Ellmgate\\state")
    expect(layout.sandboxScratch).toBe("C:\\Users\\a\\AppData\\Local\\Ellmgate\\managed-sandbox")
  })
})

describe("ManagedPaths.userDir", () => {
  it("stays in the per-process guard folder under test", () => {
    const resolved = ManagedPaths.userDir()
    expect(resolved.startsWith(os.tmpdir())).toBe(true)
    expect(resolved).not.toBe(ManagedPaths.systemUserDir())
  })

  it("uses the injected folder from the test seam", () => {
    const injected = path.join(os.tmpdir(), "ellmgate-managed-paths-probe")
    setManagedPathsForTests({ userDir: injected })
    expect(ManagedPaths.userDir()).toBe(path.resolve(injected))
    expect(ManagedPaths.user().state).toBe(path.join(path.resolve(injected), "state"))
  })

  it("derives the system user root from the account home", () => {
    expect(ManagedPaths.systemUserDir()).toBe(ManagedPaths.userRootFor(ManagedPaths.accountHome()))
  })
})
