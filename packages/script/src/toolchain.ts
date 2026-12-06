import { semver } from "bun"
import path from "node:path"

const ROOT_MANIFEST = path.resolve(import.meta.dir, "../../../package.json")

export function pinnedBunVersion(packageManager: unknown): string | undefined {
  if (typeof packageManager !== "string") return undefined
  const [tool, version] = packageManager.split("@")
  return tool === "bun" && version ? version : undefined
}

export async function assertPinnedBun(): Promise<void> {
  const manifest: { packageManager?: unknown } = await Bun.file(ROOT_MANIFEST).json()
  const pinned = pinnedBunVersion(manifest.packageManager)
  if (!pinned) throw new Error("The root package.json has no bun packageManager pin")
  if (!semver.satisfies(Bun.version, `^${pinned}`)) {
    throw new Error(`Release tooling expects bun ^${pinned} but is running bun ${Bun.version}`)
  }
}
