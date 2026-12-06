import { copyFile, mkdir, readdir, stat } from "node:fs/promises"
import { join, resolve } from "node:path"

const PACKAGE_ROOT = resolve(import.meta.dir, "..")
const SOURCE_DIR = join(PACKAGE_ROOT, "branding")
const TARGET_DIR = join(PACKAGE_ROOT, "static", "assets", "branding")

async function copyBrandingAssets(): Promise<number> {
  await mkdir(TARGET_DIR, { recursive: true })

  let copied = 0
  const entries = await readdir(SOURCE_DIR)
  for (const name of entries) {
    if (name.startsWith(".")) continue
    const sourcePath = join(SOURCE_DIR, name)
    const info = await stat(sourcePath)
    if (!info.isFile()) continue
    await copyFile(sourcePath, join(TARGET_DIR, name))
    copied += 1
  }
  return copied
}

const copied = await copyBrandingAssets()
console.log(`[sync-branding] Mirrored ${copied} file(s) to static/assets/branding/`)
