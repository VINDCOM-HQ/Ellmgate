import { randomBytes } from "node:crypto"
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises"
import path from "node:path"

export interface SyncResult {
  readonly written: readonly string[]
  readonly removed: readonly string[]
}

async function filesUnder(dir: string): Promise<string[]> {
  const exists = await stat(dir).then(
    (info) => info.isDirectory(),
    () => false,
  )
  if (!exists) return []
  const entries = await readdir(dir, { withFileTypes: true, recursive: true })
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
}

async function textOrNull(file: string): Promise<string | null> {
  const handle = Bun.file(file)
  return (await handle.exists()) ? handle.text() : null
}

async function replaceAtomically(target: string, text: string): Promise<void> {
  await mkdir(path.dirname(target), { recursive: true })
  const partial = `${target}.${randomBytes(6).toString("hex")}.partial`
  await Bun.write(partial, text)
  try {
    await rename(partial, target)
  } catch (error) {
    await rm(partial, { force: true })
    throw new Error(`could not replace ${target}`, { cause: error })
  }
}

export async function syncGeneratedTree(stagingDir: string, targetDir: string): Promise<SyncResult> {
  const staged = await filesUnder(stagingDir)
  if (staged.length === 0) throw new Error(`the generator staged no files in ${stagingDir}`)
  const changed = (
    await Promise.all(
      staged.map(async (relative) => {
        const text = await Bun.file(path.join(stagingDir, relative)).text()
        const current = await textOrNull(path.join(targetDir, relative))
        return current === text ? null : { relative, text }
      }),
    )
  ).filter((entry): entry is { relative: string; text: string } => entry !== null)
  for (const { relative, text } of changed) await replaceAtomically(path.join(targetDir, relative), text)
  const keep = new Set(staged)
  const stale = (await filesUnder(targetDir)).filter((relative) => !keep.has(relative))
  for (const relative of stale) await rm(path.join(targetDir, relative), { force: true })
  return { written: changed.map(({ relative }) => relative), removed: stale }
}
