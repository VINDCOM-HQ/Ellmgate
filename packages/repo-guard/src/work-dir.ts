import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"

export type WorkDir = { readonly path: string }

const PREFIX_PATTERN = /^repo-guard-[a-z0-9-]{1,48}$/

function tempRoot(): string {
  return realpathSync.native(tmpdir())
}

export function createWorkDir(prefix: string): WorkDir {
  if (!PREFIX_PATTERN.test(prefix)) throw new Error("invalid work directory prefix")
  return { path: mkdtempSync(join(tempRoot(), `${prefix}-`)) }
}

export function removeWorkDir(dir: WorkDir): void {
  const resolved = realpathSync.native(dir.path)
  if (dirname(resolved) !== tempRoot() || !PREFIX_PATTERN.test(basename(resolved).replace(/-[^-]+$/, ""))) {
    throw new Error("refusing to remove a directory the guard did not create")
  }
  rmSync(resolved, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
}
