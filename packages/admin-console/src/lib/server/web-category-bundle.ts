import { existsSync } from "node:fs"
import { join } from "node:path"
import {
  BUNDLED_MANIFEST_PATH,
  BUNDLED_PACK_PATH,
  BUNDLED_SAFETY_NET_PATH,
  loadBundledPack,
  loadBundledSafetyNet,
  type BundledPack,
  type SafetyNet,
} from "@ellmgate-ai/web-categories/node"
import type { WebSearchPolicy } from "@vindcom/platform-core/schemas/web-search-policy"

export interface WebCategoryBundle {
  readonly bundled: BundledPack
  readonly safetyNet: SafetyNet
}

export interface WebCategoryBundlePaths {
  readonly pack: string
  readonly manifest: string
  readonly safetyNet: string
}

const IMAGE_BUNDLE_DIRECTORY = "web-categories"

export function resolveWebCategoryBundlePaths(root: string = process.cwd()): WebCategoryBundlePaths {
  const imageDirectory = join(root, IMAGE_BUNDLE_DIRECTORY)
  const imagePack = join(imageDirectory, "pack", "categories.pack")
  if (existsSync(imagePack)) {
    return {
      pack: imagePack,
      manifest: join(imageDirectory, "pack", "manifest.json"),
      safetyNet: join(imageDirectory, "safety-net.txt"),
    }
  }
  return { pack: BUNDLED_PACK_PATH, manifest: BUNDLED_MANIFEST_PATH, safetyNet: BUNDLED_SAFETY_NET_PATH }
}

async function loadBundle(paths: WebCategoryBundlePaths): Promise<WebCategoryBundle> {
  const [bundled, safetyNet] = await Promise.all([
    loadBundledPack(paths.pack, paths.manifest),
    loadBundledSafetyNet(paths.safetyNet),
  ])
  return { bundled, safetyNet }
}

let cached: Promise<WebCategoryBundle> | null = null

export function loadWebCategoryBundle(): Promise<WebCategoryBundle> {
  if (cached === null) {
    const loading = loadBundle(resolveWebCategoryBundlePaths())
    cached = loading
    loading.catch(() => {
      if (cached === loading) cached = null
    })
  }
  return cached
}

export async function bundledCategoryPackRef(): Promise<WebSearchPolicy.PackRef | null> {
  try {
    const { bundled } = await loadWebCategoryBundle()
    return { version: bundled.manifest.version, sha256: bundled.manifest.sha256 }
  } catch {
    return null
  }
}
