import { existsSync } from "node:fs"
import { isAbsolute, join } from "node:path"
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

export const TEST_WEB_CATEGORY_DIR_ENV = "ELLMGATE_TEST_WEB_CATEGORY_DIR"

const TEST_DIRECTORY_NODE_ENVS: ReadonlySet<string> = new Set(["development", "test"])

type BundleEnvironment = Readonly<Record<string, string | undefined>>

function bundleIn(directory: string): WebCategoryBundlePaths {
  return {
    pack: join(directory, "pack", "categories.pack"),
    manifest: join(directory, "pack", "manifest.json"),
    safetyNet: join(directory, "safety-net.txt"),
  }
}

function testBundleDirectory(environment: BundleEnvironment): string | null {
  const directory = environment[TEST_WEB_CATEGORY_DIR_ENV]?.trim()
  if (!directory || !isAbsolute(directory)) return null
  return TEST_DIRECTORY_NODE_ENVS.has(environment.NODE_ENV ?? "") ? directory : null
}

export function resolveWebCategoryBundlePaths(
  root: string = process.cwd(),
  environment: BundleEnvironment = process.env,
): WebCategoryBundlePaths {
  const testDirectory = testBundleDirectory(environment)
  if (testDirectory !== null) return bundleIn(testDirectory)
  const image = bundleIn(join(root, IMAGE_BUNDLE_DIRECTORY))
  if (existsSync(image.pack)) return image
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
