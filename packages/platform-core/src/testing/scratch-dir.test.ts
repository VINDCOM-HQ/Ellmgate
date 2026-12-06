import { afterEach, describe, expect, it } from "bun:test"
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join, sep } from "node:path"
import {
  SCRATCH_MARKER_FILE,
  ScratchDirRefusedError,
  createScratchDir,
  createScratchDirSync,
  removeScratchDescendant,
  removeScratchDescendantSync,
  removeScratchDir,
  removeScratchDirSync,
  type ScratchDir,
} from "./scratch-dir"

const originalCwd = process.cwd()
const created: ScratchDir[] = []

function scratch(prefix = "scratch-dir-test"): ScratchDir {
  const dir = createScratchDirSync(prefix)
  created.push(dir)
  return dir
}

function sameDir(left: string, right: string): boolean {
  const normalise = (path: string) => (process.platform === "win32" ? path.toLowerCase() : path)
  return normalise(left) === normalise(right)
}

afterEach(() => {
  process.chdir(originalCwd)
  for (const dir of created.splice(0)) removeScratchDirSync(dir)
})

describe("createScratchDirSync", () => {
  it("creates a directory directly under the OS temp directory with a unique marker", () => {
    const dir = scratch("unit-prefix")
    expect(sameDir(dirname(dir.path), realpathSync.native(tmpdir()))).toBe(true)
    expect(basename(dir.path).startsWith("unit-prefix-")).toBe(true)
    expect(readFileSync(join(dir.path, SCRATCH_MARKER_FILE), "utf8")).toBe(dir.token)
    expect(dir.token).not.toBe(scratch().token)
  })

  it.each(["", "../escape", "a/b", "a\\b", ".hidden", "x".repeat(65)])("rejects the prefix %p", (prefix) => {
    expect(() => createScratchDirSync(prefix)).toThrow()
  })
})

describe("removeScratchDirSync", () => {
  it("removes a scratch directory and everything in it", () => {
    const dir = createScratchDirSync("remove-me")
    mkdirSync(join(dir.path, "nested"))
    writeFileSync(join(dir.path, "nested", "file.txt"), "x")
    removeScratchDirSync(dir)
    expect(existsSync(dir.path)).toBe(false)
  })

  it("is a no-op when setup never created a directory", () => {
    expect(() => removeScratchDirSync(undefined)).not.toThrow()
  })

  it("is a no-op when the scratch directory is already gone", () => {
    const dir = createScratchDirSync("already-gone")
    removeScratchDirSync(dir)
    expect(() => removeScratchDirSync(dir)).not.toThrow()
  })

  it.each(["", ".", "relative", "relative/child"])(
    "refuses the path %p and leaves the working directory intact",
    (path) => {
      const victim = scratch("cwd-victim")
      writeFileSync(join(victim.path, "keep.txt"), "keep")
      process.chdir(victim.path)
      expect(() => removeScratchDirSync({ path, token: victim.token })).toThrow()
      expect(readFileSync(join(victim.path, "keep.txt"), "utf8")).toBe("keep")
    },
  )

  it("refuses a directory outside the OS temp directory", () => {
    const packageRoot = join(import.meta.dir, "..", "..")
    expect(() => removeScratchDirSync({ path: packageRoot, token: scratch().token })).toThrow()
    expect(existsSync(join(packageRoot, "package.json"))).toBe(true)
  })

  it("refuses the OS temp directory itself", () => {
    expect(() => removeScratchDirSync({ path: realpathSync.native(tmpdir()), token: scratch().token })).toThrow()
  })

  it("refuses a nested directory even when it carries the marker", () => {
    const dir = scratch()
    const nested = join(dir.path, "nested")
    mkdirSync(nested)
    writeFileSync(join(nested, SCRATCH_MARKER_FILE), dir.token)
    expect(() => removeScratchDirSync({ path: nested, token: dir.token })).toThrow()
    expect(existsSync(nested)).toBe(true)
  })

  it("refuses a temp directory without the marker", () => {
    const dir = scratch()
    const unmarked = { path: dir.path, token: dir.token }
    writeFileSync(join(dir.path, SCRATCH_MARKER_FILE), "a-different-token-that-is-long-enough")
    expect(() => removeScratchDirSync(unmarked)).toThrow()
    expect(existsSync(dir.path)).toBe(true)
    writeFileSync(join(dir.path, SCRATCH_MARKER_FILE), dir.token)
  })

  it("refuses a short or missing token", () => {
    const dir = scratch()
    expect(() => removeScratchDirSync({ path: dir.path, token: "" })).toThrow()
    expect(existsSync(dir.path)).toBe(true)
  })

  it("refuses while the working directory is inside the scratch directory", () => {
    const dir = scratch()
    mkdirSync(join(dir.path, "inner"))
    process.chdir(join(dir.path, "inner"))
    expect(() => removeScratchDirSync(dir)).toThrow()
    expect(existsSync(dir.path)).toBe(true)
  })

  it("refuses while the working directory is a child whose name starts with two dots", () => {
    const dir = scratch()
    const dotted = join(dir.path, "..cwd")
    mkdirSync(dotted)
    writeFileSync(join(dotted, "keep.txt"), "keep")
    process.chdir(dotted)
    expect(() => removeScratchDirSync(dir)).toThrow(ScratchDirRefusedError)
    expect(existsSync(join(dotted, "keep.txt"))).toBe(true)
  })
})

describe("removeScratchDescendantSync with dot-prefixed names", () => {
  it("removes a descendant whose name starts with two dots", () => {
    const root = scratch()
    const dotted = join(root.path, "..hidden")
    mkdirSync(join(dotted, "deep"), { recursive: true })
    removeScratchDescendantSync(root, dotted)
    expect(existsSync(dotted)).toBe(false)
    expect(existsSync(root.path)).toBe(true)
  })

  it("refuses a descendant when the working directory is inside a two-dot child of it", () => {
    const root = scratch()
    const nested = join(root.path, "nested")
    const dotted = join(nested, "..cwd")
    mkdirSync(dotted, { recursive: true })
    process.chdir(dotted)
    expect(() => removeScratchDescendantSync(root, nested)).toThrow(ScratchDirRefusedError)
    expect(existsSync(dotted)).toBe(true)
  })
})

describe("removeScratchDescendantSync", () => {
  it("removes a directory nested inside a scratch directory", () => {
    const root = scratch()
    const nested = join(root.path, "home", "worktrees", "one")
    mkdirSync(nested, { recursive: true })
    writeFileSync(join(nested, "file.txt"), "x")
    removeScratchDescendantSync(root, nested)
    expect(existsSync(nested)).toBe(false)
    expect(existsSync(join(root.path, "home", "worktrees"))).toBe(true)
  })

  it("is a no-op when the nested directory is already gone", () => {
    const root = scratch()
    expect(() => removeScratchDescendantSync(root, join(root.path, "missing"))).not.toThrow()
  })

  it.each(["", ".", "relative"])("refuses the target %p", (target) => {
    const root = scratch()
    writeFileSync(join(root.path, "keep.txt"), "keep")
    process.chdir(root.path)
    expect(() => removeScratchDescendantSync(root, target)).toThrow()
    expect(existsSync(join(root.path, "keep.txt"))).toBe(true)
  })

  it("refuses the scratch root itself and anything outside it", () => {
    const root = scratch()
    const other = scratch()
    expect(() => removeScratchDescendantSync(root, root.path)).toThrow()
    expect(() => removeScratchDescendantSync(root, other.path)).toThrow()
    expect(() => removeScratchDescendantSync(root, join(root.path, "..", basename(other.path)))).toThrow()
    expect(existsSync(other.path)).toBe(true)
  })

  it("refuses when the root is not a marked scratch directory", () => {
    const root = scratch()
    const nested = join(root.path, "nested")
    mkdirSync(nested)
    expect(() => removeScratchDescendantSync({ path: root.path, token: "x".repeat(72) }, nested)).toThrow()
    expect(existsSync(nested)).toBe(true)
  })

  it("refuses a nested directory that contains the working directory", () => {
    const root = scratch()
    const nested = join(root.path, "nested")
    mkdirSync(join(nested, "inner"), { recursive: true })
    process.chdir(join(nested, "inner"))
    expect(() => removeScratchDescendantSync(root, nested)).toThrow()
    expect(existsSync(nested)).toBe(true)
  })

  it("removes asynchronously too", async () => {
    const root = scratch()
    const nested = join(root.path, "async-nested")
    mkdirSync(nested)
    await removeScratchDescendant(root, nested)
    expect(existsSync(nested)).toBe(false)
  })
})

function unlinkLink(link: string): void {
  try {
    unlinkSync(link)
  } catch {
    rmdirSync(link)
  }
}

function linkDirectory(target: string, link: string): boolean {
  try {
    symlinkSync(target, link, "junction")
    return true
  } catch {
    return false
  }
}

function shortPath(path: string): string | null {
  if (process.platform !== "win32") return null
  const result = Bun.spawnSync(["cmd", "/d", "/s", "/c", `"for %I in ("${path}") do @echo %~sI"`], {
    stdout: "pipe",
    windowsVerbatimArguments: true,
  })
  const short = result.stdout.toString().trim()
  return result.exitCode === 0 && short.length > 0 && short.toLowerCase() !== path.toLowerCase() ? short : null
}

describe("Windows path edge cases", () => {
  it.each(["\\\\?\\", "\\\\.\\", "//?/", "//./"])("refuses device-namespace prefix %p", (prefix) => {
    const dir = scratch()
    expect(() => removeScratchDirSync({ path: `${prefix}${dir.path}`, token: dir.token })).toThrow(
      ScratchDirRefusedError,
    )
    expect(() => removeScratchDescendantSync(dir, `${prefix}${join(dir.path, "nested")}`)).toThrow(
      ScratchDirRefusedError,
    )
    expect(existsSync(dir.path)).toBe(true)
  })

  it("refuses a junction or symlink as the scratch directory", () => {
    const real = scratch()
    writeFileSync(join(real.path, "keep.txt"), "keep")
    const link = join(dirname(real.path), `${basename(real.path)}-link`)
    if (!linkDirectory(real.path, link)) return
    try {
      expect(() => removeScratchDirSync({ path: link, token: real.token })).toThrow(ScratchDirRefusedError)
      expect(existsSync(join(real.path, "keep.txt"))).toBe(true)
    } finally {
      unlinkLink(link)
    }
  })

  it("refuses a junction or symlink as the descendant target", () => {
    const root = scratch()
    const outside = scratch()
    writeFileSync(join(outside.path, "keep.txt"), "keep")
    const link = join(root.path, "link")
    if (!linkDirectory(outside.path, link)) return
    try {
      expect(() => removeScratchDescendantSync(root, link)).toThrow(ScratchDirRefusedError)
      expect(existsSync(join(outside.path, "keep.txt"))).toBe(true)
    } finally {
      unlinkLink(link)
    }
  })

  it("refuses a descendant reached through a junction that leaves the root", () => {
    const root = scratch()
    const outside = scratch()
    mkdirSync(join(outside.path, "sub"))
    writeFileSync(join(outside.path, "sub", "keep.txt"), "keep")
    const link = join(root.path, "link")
    if (!linkDirectory(outside.path, link)) return
    try {
      expect(() => removeScratchDescendantSync(root, join(link, "sub"))).toThrow(ScratchDirRefusedError)
      expect(existsSync(join(outside.path, "sub", "keep.txt"))).toBe(true)
    } finally {
      unlinkLink(link)
    }
  })

  it("does not follow a nested junction when removing a scratch directory", () => {
    const root = createScratchDirSync("nested-junction-root")
    const outside = scratch()
    writeFileSync(join(outside.path, "keep.txt"), "keep")
    mkdirSync(join(root.path, "inner"))
    const linked = linkDirectory(outside.path, join(root.path, "inner", "link"))
    removeScratchDirSync(root)
    expect(existsSync(root.path)).toBe(false)
    if (linked) expect(readFileSync(join(outside.path, "keep.txt"), "utf8")).toBe("keep")
  })

  it("refuses .. escapes out of the scratch root", () => {
    const root = scratch()
    const other = scratch()
    mkdirSync(join(root.path, "nested"))
    const escape = join(root.path, "nested", "..", "..", basename(other.path))
    expect(() => removeScratchDescendantSync(root, escape)).toThrow(ScratchDirRefusedError)
    expect(() => removeScratchDescendantSync(root, `${root.path}${sep}nested${sep}..`)).toThrow(ScratchDirRefusedError)
    expect(existsSync(other.path)).toBe(true)
    expect(existsSync(join(root.path, "nested"))).toBe(true)
  })

  it.skipIf(process.platform !== "win32")("accepts an upper-cased scratch root", () => {
    const root = createScratchDirSync("upper-case-root")
    mkdirSync(join(root.path, "nested"))
    const upper = { path: root.path.toUpperCase(), token: root.token }
    removeScratchDescendantSync(upper, join(root.path, "nested").toUpperCase())
    expect(existsSync(join(root.path, "nested"))).toBe(false)
    expect(() => removeScratchDescendantSync(upper, root.path)).toThrow(ScratchDirRefusedError)
    removeScratchDirSync(upper)
    expect(existsSync(root.path)).toBe(false)
  })

  it("accepts an 8.3 short-name scratch root where the volume has short names", () => {
    const root = createScratchDirSync("short-name-root-with-long-name")
    const short = shortPath(root.path)
    if (short === null) {
      removeScratchDirSync(root)
      return
    }
    mkdirSync(join(root.path, "nested"))
    removeScratchDescendantSync({ path: short, token: root.token }, join(short, "nested"))
    expect(existsSync(join(root.path, "nested"))).toBe(false)
    removeScratchDirSync({ path: short, token: root.token })
    expect(existsSync(root.path)).toBe(false)
  })
})

describe("async scratch directories", () => {
  it("creates and removes a scratch directory", async () => {
    const dir = await createScratchDir("async-scratch")
    expect(readFileSync(join(dir.path, SCRATCH_MARKER_FILE), "utf8")).toBe(dir.token)
    await removeScratchDir(dir)
    expect(existsSync(dir.path)).toBe(false)
  })

  it("refuses an empty path without touching the working directory", async () => {
    const victim = scratch("async-cwd-victim")
    writeFileSync(join(victim.path, "keep.txt"), "keep")
    process.chdir(victim.path)
    await expect(removeScratchDir({ path: "", token: victim.token })).rejects.toThrow()
    expect(existsSync(join(victim.path, "keep.txt"))).toBe(true)
  })

  it("is a no-op when setup never created a directory", async () => {
    await expect(removeScratchDir(undefined)).resolves.toBeUndefined()
  })
})
