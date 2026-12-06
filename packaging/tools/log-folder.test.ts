import { afterEach, describe, expect, it } from "bun:test"
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import path from "node:path"
import { REPO_ROOT } from "@ellmgate-ai/script"
import {
  createScratchDirSync,
  removeScratchDirSync,
  type ScratchDir,
} from "../../packages/platform-core/src/testing/scratch-dir"

const HELPER = path.join(REPO_ROOT, "packaging/mdm/common/ellmgate-log-folder.sh")
const MARKER = ".ellmgate-machine-logs"
const MARKER_CONTENT = "ellmgate-machine-logs:v1\n"
const unix = process.platform !== "win32"
const owner = unix ? String(process.getuid?.() ?? "") : ""
const group = unix ? String(process.getgid?.() ?? "") : ""
const scratch: { dir?: ScratchDir } = {}

afterEach(() => {
  removeScratchDirSync(scratch.dir)
  scratch.dir = undefined
})

function freshScratch(): string {
  const dir = createScratchDirSync("ellmgate-log-folder-")
  scratch.dir = dir
  return dir.path
}

function removeEntry(entry: string): void {
  if (!existsSync(entry) && !isLink(entry)) return
  if (lstatSync(entry).isDirectory()) rmdirSync(entry)
  else unlinkSync(entry)
}

function isLink(entry: string): boolean {
  try {
    return lstatSync(entry).isSymbolicLink()
  } catch {
    return false
  }
}

async function prepare(...args: readonly string[]): Promise<{ readonly code: number; readonly stderr: string }> {
  const child = Bun.spawn(["sh", HELPER, ...args], { stdout: "ignore", stderr: "pipe" })
  const stderr = await new Response(child.stderr).text()
  return { code: await child.exited, stderr }
}

describe("ellmgate-log-folder helper", () => {
  it("parses", async () => {
    const child = Bun.spawn(["sh", "-n", HELPER], { stderr: "pipe" })
    expect(await child.exited).toBe(0)
  })

  it.skipIf(!unix)("creates the folder with the given owner, writable by that owner alone", async () => {
    const logs = path.join(freshScratch(), "logs")
    expect((await prepare(logs, owner, group)).code).toBe(0)
    const info = statSync(logs)
    expect(info.isDirectory()).toBe(true)
    expect(info.mode & 0o7777).toBe(0o755)
    expect(String(info.uid)).toBe(owner)
    expect((await prepare(logs, owner, group)).code).toBe(0)
  })

  it.skipIf(!unix)("replaces a symbolic link at the path and leaves its target alone", async () => {
    const root = freshScratch()
    const target = path.join(root, "target")
    mkdirSync(target, { mode: 0o755 })
    symlinkSync(target, path.join(root, "logs"))
    expect((await prepare(path.join(root, "logs"), owner, group)).code).toBe(0)
    expect(lstatSync(path.join(root, "logs")).isDirectory()).toBe(true)
    expect(statSync(target).mode & 0o7777).toBe(0o755)
  })

  it.skipIf(!unix)("refuses a file or a folder owned by anyone but the given owner", async () => {
    const root = freshScratch()
    const file = path.join(root, "logs")
    writeFileSync(file, "")
    const refusedFile = await prepare(file, owner, group)
    expect(refusedFile.code).toBe(1)
    expect(refusedFile.stderr).toContain("is not a directory")
    const folder = path.join(root, "other")
    mkdirSync(folder, { mode: 0o755 })
    const stranger = String(Number(owner) + 1)
    const refusedFolder = await prepare(folder, stranger, group)
    expect(refusedFolder.code).toBe(1)
    expect(refusedFolder.stderr).toContain(`is not owned by uid ${stranger}`)
    expect(statSync(folder).mode & 0o7777).toBe(0o755)
  })

  it.skipIf(!unix)("removes numeric entries held by another uid and keeps the owner's own entries", async () => {
    const root = freshScratch()
    const logs = path.join(root, "logs")
    expect((await prepare(logs, owner, group)).code).toBe(0)
    const kept = path.join(root, "kept")
    mkdirSync(kept)
    writeFileSync(path.join(kept, "file"), "")
    const squatted = String(Number(owner) + 1)
    mkdirSync(path.join(logs, owner))
    mkdirSync(path.join(logs, squatted))
    writeFileSync(path.join(logs, squatted, "log"), "")
    symlinkSync(kept, path.join(logs, String(Number(owner) + 2)))
    writeFileSync(path.join(logs, `0${owner}`), "")
    mkdirSync(path.join(logs, "notes"))
    writeFileSync(path.join(logs, ".hidden"), "")
    const swept = await prepare(logs, owner, group)
    expect(swept.code).toBe(0)
    expect(swept.stderr).toContain(`removed ${logs}/${squatted}, which uid ${owner} held in place of uid ${squatted}`)
    expect(readdirSync(logs).sort()).toEqual([owner, "notes", ".hidden", MARKER].sort())
    expect(existsSync(path.join(kept, "file"))).toBe(true)
  })

  it.skipIf(!unix)("writes the machine log marker owned by the owner, mode 0644, with the fixed content", async () => {
    const logs = path.join(freshScratch(), "logs")
    expect((await prepare(logs, owner, group)).code).toBe(0)
    const marker = path.join(logs, MARKER)
    const info = lstatSync(marker)
    expect(info.isFile()).toBe(true)
    expect(info.mode & 0o7777).toBe(0o644)
    expect(String(info.uid)).toBe(owner)
    expect(readFileSync(marker, "utf8")).toBe(MARKER_CONTENT)
  })

  it.skipIf(!unix)("replaces a marker that is a link, a folder or has other content", async () => {
    const root = freshScratch()
    const logs = path.join(root, "logs")
    expect((await prepare(logs, owner, group)).code).toBe(0)
    const marker = path.join(logs, MARKER)
    const target = path.join(root, "target")
    writeFileSync(target, "untouched")
    for (const plant of [
      () => symlinkSync(target, marker),
      () => mkdirSync(marker),
      () => writeFileSync(marker, "something else"),
    ]) {
      removeEntry(marker)
      plant()
      expect((await prepare(logs, owner, group)).code).toBe(0)
      expect(lstatSync(marker).isFile()).toBe(true)
      expect(statSync(marker).mode & 0o7777).toBe(0o644)
      expect(readFileSync(marker, "utf8")).toBe(MARKER_CONTENT)
    }
    expect(readFileSync(target, "utf8")).toBe("untouched")
  })

  it("refuses relative paths, bare names and non-numeric ids", async () => {
    for (const args of [
      ["logs", "0", "0"],
      ["/logs", "0", "0"],
      ["/var/log/..", "0", "0"],
      ["/var/log/ellmgate", "root", "0"],
      ["/var/log/ellmgate", "0", ""],
      ["/var/log/ellmgate", "0"],
    ]) {
      expect((await prepare(...args)).code).toBe(2)
    }
  })
})
