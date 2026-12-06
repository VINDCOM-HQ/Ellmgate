import { randomUUID } from "node:crypto"
import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, type Stats } from "node:fs"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, isAbsolute, join, relative, sep } from "node:path"
import { fileURLToPath } from "node:url"

export const SCRATCH_MARKER_FILE = ".ellmgate-test-scratch"

export type ScratchDir = {
  readonly path: string
  readonly token: string
}

const PREFIX_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const MIN_TOKEN_LENGTH = 32
const DEVICE_NAMESPACE_PREFIX = /^[\\/]{2}[?.][\\/]/
const REMOVE_OPTIONS = { recursive: true, force: true, maxRetries: 10, retryDelay: 50 } as const

export class ScratchDirRefusedError extends Error {
  constructor(reason: string, path: unknown) {
    super(`Refusing to remove ${JSON.stringify(path)}: ${reason}`)
    this.name = "ScratchDirRefusedError"
  }
}

function comparable(path: string): string {
  return process.platform === "win32" ? path.toLowerCase() : path
}

function samePath(left: string, right: string): boolean {
  return comparable(left) === comparable(right)
}

function containsOrEquals(parent: string, child: string): boolean {
  const offset = relative(comparable(parent), comparable(child))
  return offset === "" || (offset !== ".." && !offset.startsWith(`..${sep}`) && !isAbsolute(offset))
}

function scratchRoot(): string {
  const root = realpathSync.native(tmpdir())
  if (!isAbsolute(root) || dirname(root) === root) {
    throw new Error(`The OS temp directory ${JSON.stringify(root)} cannot hold test scratch directories`)
  }
  return root
}

function scratchTemplate(prefix: string): string {
  if (!PREFIX_PATTERN.test(prefix)) throw new Error(`Invalid scratch directory prefix ${JSON.stringify(prefix)}`)
  return join(scratchRoot(), `${prefix}-`)
}

function protectedPaths(): string[] {
  return [process.cwd(), dirname(fileURLToPath(import.meta.url))].flatMap((path) => {
    try {
      return [realpathSync.native(path)]
    } catch {
      return [path]
    }
  })
}

function existingEntry(path: string): Stats | null {
  try {
    return lstatSync(path) ?? null
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null
    throw error
  }
}

function assertPathShape(path: unknown): asserts path is string {
  if (typeof path !== "string" || path.length === 0) throw new ScratchDirRefusedError("empty path", path)
  if (path.includes("\0")) throw new ScratchDirRefusedError("path contains a null byte", path)
  if (DEVICE_NAMESPACE_PREFIX.test(path)) throw new ScratchDirRefusedError("device namespace path", path)
  if (!isAbsolute(path)) throw new ScratchDirRefusedError("path is not absolute", path)
}

function assertShape(dir: ScratchDir): void {
  assertPathShape(dir.path)
  if (typeof dir.token !== "string" || dir.token.length < MIN_TOKEN_LENGTH) {
    throw new ScratchDirRefusedError("missing scratch token", dir.path)
  }
}

function assertMarker(path: string, token: string): void {
  const marker = join(path, SCRATCH_MARKER_FILE)
  const entry = existingEntry(marker)
  if (entry === null || !entry.isFile() || entry.isSymbolicLink()) {
    throw new ScratchDirRefusedError("scratch marker is missing", path)
  }
  if (readFileSync(marker, "utf8") !== token) throw new ScratchDirRefusedError("scratch marker does not match", path)
}

export function removableScratchPath(dir: ScratchDir): string | null {
  assertShape(dir)
  const entry = existingEntry(dir.path)
  if (entry === null) return null
  if (entry.isSymbolicLink() || !entry.isDirectory()) throw new ScratchDirRefusedError("not a directory", dir.path)
  const resolved = realpathSync.native(dir.path)
  if (!samePath(dirname(resolved), scratchRoot())) {
    throw new ScratchDirRefusedError("not a direct child of the OS temp directory", dir.path)
  }
  if (protectedPaths().some((path) => containsOrEquals(resolved, path))) {
    throw new ScratchDirRefusedError("contains the working directory or this package", dir.path)
  }
  assertMarker(resolved, dir.token)
  return resolved
}

function newToken(): string {
  return `${randomUUID()}${randomUUID()}`
}

export function createScratchDirSync(prefix: string): ScratchDir {
  const path = realpathSync.native(mkdtempSync(scratchTemplate(prefix)))
  const token = newToken()
  writeFileSync(join(path, SCRATCH_MARKER_FILE), token, { flag: "wx", mode: 0o600 })
  return { path, token }
}

export async function createScratchDir(prefix: string): Promise<ScratchDir> {
  const path = realpathSync.native(await mkdtemp(scratchTemplate(prefix)))
  const token = newToken()
  await writeFile(join(path, SCRATCH_MARKER_FILE), token, { flag: "wx", mode: 0o600 })
  return { path, token }
}

export function removeScratchDirSync(dir: ScratchDir | undefined): void {
  if (dir === undefined) return
  const target = removableScratchPath(dir)
  if (target !== null) rmSync(target, REMOVE_OPTIONS)
}

export async function removeScratchDir(dir: ScratchDir | undefined): Promise<void> {
  if (dir === undefined) return
  const target = removableScratchPath(dir)
  if (target !== null) await rm(target, REMOVE_OPTIONS)
}

function isStrictlyInside(parent: string, child: string): boolean {
  return containsOrEquals(parent, child) && !samePath(parent, child)
}

export function removableScratchDescendant(root: ScratchDir, target: string): string | null {
  const resolvedRoot = removableScratchPath(root)
  if (resolvedRoot === null) throw new ScratchDirRefusedError("scratch root does not exist", root.path)
  assertPathShape(target)
  const entry = existingEntry(target)
  if (entry === null) return null
  if (entry.isSymbolicLink() || !entry.isDirectory()) throw new ScratchDirRefusedError("not a directory", target)
  const resolved = realpathSync.native(target)
  if (!isStrictlyInside(resolvedRoot, resolved)) {
    throw new ScratchDirRefusedError("not inside the scratch directory", target)
  }
  if (protectedPaths().some((path) => containsOrEquals(resolved, path))) {
    throw new ScratchDirRefusedError("contains the working directory or this package", target)
  }
  return resolved
}

export function removeScratchDescendantSync(root: ScratchDir, target: string): void {
  const resolved = removableScratchDescendant(root, target)
  if (resolved !== null) rmSync(resolved, REMOVE_OPTIONS)
}

export async function removeScratchDescendant(root: ScratchDir, target: string): Promise<void> {
  const resolved = removableScratchDescendant(root, target)
  if (resolved !== null) await rm(resolved, REMOVE_OPTIONS)
}
