import { afterEach, describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { syncGeneratedTree } from "./codegen-sync.js"

const scratchDirs: string[] = []

function scratchTree(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(path.join(tmpdir(), "sdk-codegen-sync-"))
  scratchDirs.push(root)
  for (const [relative, text] of Object.entries(files)) {
    const target = path.join(root, relative)
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, text)
  }
  return root
}

function listTree(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .sort()
}

afterEach(() => {
  for (const dir of scratchDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("syncGeneratedTree", () => {
  it("leaves unchanged files untouched so concurrent readers never see them vanish", async () => {
    const staging = scratchTree({ "contract.gen.ts": "same", "client/index.ts": "same" })
    const target = scratchTree({ "contract.gen.ts": "same", "client/index.ts": "same" })
    const before = statSync(path.join(target, "contract.gen.ts")).mtimeMs
    const result = await syncGeneratedTree(staging, target)
    expect(result).toEqual({ written: [], removed: [] })
    expect(statSync(path.join(target, "contract.gen.ts")).mtimeMs).toBe(before)
  })

  it("replaces changed files, adds new ones and removes stale ones", async () => {
    const staging = scratchTree({ "contract.gen.ts": "new", "core/added.gen.ts": "added", "kept.ts": "kept" })
    const target = scratchTree({ "contract.gen.ts": "old", "stale.gen.ts": "stale", "kept.ts": "kept" })
    const result = await syncGeneratedTree(staging, target)
    expect([...result.written].sort()).toEqual(["contract.gen.ts", "core/added.gen.ts"])
    expect(result.removed).toEqual(["stale.gen.ts"])
    expect(listTree(target)).toEqual(["contract.gen.ts", "core/added.gen.ts", "kept.ts"])
    expect(readFileSync(path.join(target, "contract.gen.ts"), "utf8")).toBe("new")
  })

  it("creates the target tree when it does not exist yet", async () => {
    const staging = scratchTree({ "contract.gen.ts": "fresh" })
    const target = path.join(scratchTree({}), "generated")
    await syncGeneratedTree(staging, target)
    expect(listTree(target)).toEqual(["contract.gen.ts"])
  })

  it("refuses an empty staging tree instead of wiping the generated SDK", async () => {
    const staging = scratchTree({})
    const target = scratchTree({ "contract.gen.ts": "keep" })
    await expect(syncGeneratedTree(staging, target)).rejects.toThrow("staged no files")
    expect(existsSync(path.join(target, "contract.gen.ts"))).toBe(true)
  })
})
