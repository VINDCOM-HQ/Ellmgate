import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { sha256Hex } from "./hash"
import { parseManifest, type PackManifest } from "./manifest"
import { decodePack, type CategoryPack } from "./pack"
import { parseSafetyNet, type SafetyNet } from "./safety-net"

export const BUNDLED_PACK_PATH = fileURLToPath(new URL("../pack/categories.pack", import.meta.url))
export const BUNDLED_MANIFEST_PATH = fileURLToPath(new URL("../pack/manifest.json", import.meta.url))
export const BUNDLED_SAFETY_NET_PATH = fileURLToPath(new URL("../safety-net.txt", import.meta.url))

export interface BundledPack {
  readonly pack: CategoryPack
  readonly bytes: Uint8Array
  readonly manifest: PackManifest
}

export async function loadBundledPack(
  packPath: string = BUNDLED_PACK_PATH,
  manifestPath: string = BUNDLED_MANIFEST_PATH,
): Promise<BundledPack> {
  const bytes = new Uint8Array(await readFile(packPath))
  const manifest = parseManifest(await readFile(manifestPath, "utf8"))
  if (sha256Hex(bytes) !== manifest.sha256) throw new Error("The category pack does not match its manifest sha256")
  return { pack: decodePack(bytes), bytes, manifest }
}

export async function loadBundledSafetyNet(path: string = BUNDLED_SAFETY_NET_PATH): Promise<SafetyNet> {
  return parseSafetyNet(await readFile(path, "utf8"))
}
