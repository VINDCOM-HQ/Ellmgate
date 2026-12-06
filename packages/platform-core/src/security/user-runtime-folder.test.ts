import { describe, expect, it } from "bun:test"
import { userRuntimeFolder, type UserRuntimeFolderDeps } from "./user-runtime-folder"

const UID = 501

function folder(overrides: Partial<{ uid: number; mode: number; directory: boolean; link: boolean }> = {}) {
  return {
    uid: overrides.uid ?? UID,
    mode: overrides.mode ?? 0o40700,
    isDirectory: () => overrides.directory ?? true,
    isSymbolicLink: () => overrides.link ?? false,
  }
}

function deps(overrides: Partial<UserRuntimeFolderDeps> = {}): UserRuntimeFolderDeps {
  return {
    platform: "linux",
    uid: UID,
    darwinUserTempDir: () => "/var/folders/ab/cd/T/",
    lstat: () => folder(),
    ...overrides,
  }
}

describe("userRuntimeFolder", () => {
  it("uses the per-user runtime folder systemd creates on Linux", () => {
    const seen: string[] = []
    const base = userRuntimeFolder(
      deps({
        lstat: (target) => {
          seen.push(target)
          return folder()
        },
      }),
    )
    expect(base).toBe("/run/user/501")
    expect(seen).toEqual(["/run/user/501"])
  })

  it("uses the macOS per-user temporary folder from the operating system", () => {
    expect(userRuntimeFolder(deps({ platform: "darwin" }))).toBe("/var/folders/ab/cd/T")
  })

  it("falls back to the system temporary folder when the per-user folder is not private", () => {
    expect(userRuntimeFolder(deps({ lstat: () => folder({ mode: 0o40755 }) }))).toBe("/tmp")
    expect(userRuntimeFolder(deps({ lstat: () => folder({ uid: 0 }) }))).toBe("/tmp")
    expect(userRuntimeFolder(deps({ lstat: () => folder({ link: true }) }))).toBe("/tmp")
    expect(userRuntimeFolder(deps({ lstat: () => folder({ directory: false }) }))).toBe("/tmp")
    expect(userRuntimeFolder(deps({ lstat: () => undefined }))).toBe("/tmp")
    expect(userRuntimeFolder(deps({ uid: undefined }))).toBe("/tmp")
    expect(userRuntimeFolder(deps({ platform: "darwin", darwinUserTempDir: () => undefined }))).toBe("/tmp")
    expect(userRuntimeFolder(deps({ platform: "darwin", darwinUserTempDir: () => "relative/T" }))).toBe("/tmp")
  })

  it("never consults the environment", () => {
    const saved = process.env.XDG_RUNTIME_DIR
    process.env.XDG_RUNTIME_DIR = "/tmp/attacker"
    try {
      expect(userRuntimeFolder(deps({ lstat: () => undefined }))).toBe("/tmp")
    } finally {
      if (saved === undefined) delete process.env.XDG_RUNTIME_DIR
      else process.env.XDG_RUNTIME_DIR = saved
    }
  })
})
