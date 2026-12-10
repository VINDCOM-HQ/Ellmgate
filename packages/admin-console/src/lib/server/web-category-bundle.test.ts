import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { BUNDLED_MANIFEST_PATH, BUNDLED_PACK_PATH, BUNDLED_SAFETY_NET_PATH } from "@ellmgate-ai/web-categories/node"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { TEST_WEB_CATEGORY_DIR_ENV, resolveWebCategoryBundlePaths } from "./web-category-bundle"

const scratches: ScratchDir[] = []

afterEach(() => {
  for (const scratch of scratches.splice(0)) removeScratchDirSync(scratch)
})

function scratchDir(): string {
  const scratch = createScratchDirSync("web-category-bundle-test")
  scratches.push(scratch)
  return scratch.path
}

function imageLayout(root: string): string {
  const directory = join(root, "web-categories")
  mkdirSync(join(directory, "pack"), { recursive: true })
  writeFileSync(join(directory, "pack", "categories.pack"), "pack")
  return directory
}

const BUNDLED = { pack: BUNDLED_PACK_PATH, manifest: BUNDLED_MANIFEST_PATH, safetyNet: BUNDLED_SAFETY_NET_PATH }

describe("resolveWebCategoryBundlePaths", () => {
  it("uses the pack bundled with the package when the image has no web-categories folder", () => {
    expect(resolveWebCategoryBundlePaths(scratchDir(), {})).toEqual(BUNDLED)
  })

  it("uses the image's web-categories folder when it holds a pack", () => {
    const root = scratchDir()
    const directory = imageLayout(root)
    expect(resolveWebCategoryBundlePaths(root, {})).toEqual({
      pack: join(directory, "pack", "categories.pack"),
      manifest: join(directory, "pack", "manifest.json"),
      safetyNet: join(directory, "safety-net.txt"),
    })
  })

  it("uses a test category folder in a development or test runtime", () => {
    const directory = imageLayout(scratchDir())
    for (const nodeEnv of ["development", "test"]) {
      expect(
        resolveWebCategoryBundlePaths(scratchDir(), { NODE_ENV: nodeEnv, [TEST_WEB_CATEGORY_DIR_ENV]: directory }),
      ).toEqual({
        pack: join(directory, "pack", "categories.pack"),
        manifest: join(directory, "pack", "manifest.json"),
        safetyNet: join(directory, "safety-net.txt"),
      })
    }
  })

  it("fails closed on a test category folder without a pack instead of falling back to the bundled pack", () => {
    const directory = join(scratchDir(), "missing")
    expect(
      resolveWebCategoryBundlePaths(scratchDir(), { NODE_ENV: "test", [TEST_WEB_CATEGORY_DIR_ENV]: directory }).pack,
    ).toBe(join(directory, "pack", "categories.pack"))
  })

  it("ignores the test category folder in production and when NODE_ENV is unset or unknown", () => {
    const directory = imageLayout(scratchDir())
    for (const nodeEnv of ["production", undefined, "", "staging"]) {
      expect(
        resolveWebCategoryBundlePaths(scratchDir(), { NODE_ENV: nodeEnv, [TEST_WEB_CATEGORY_DIR_ENV]: directory }),
      ).toEqual(BUNDLED)
    }
  })

  it("ignores a relative test category folder", () => {
    expect(
      resolveWebCategoryBundlePaths(scratchDir(), { NODE_ENV: "test", [TEST_WEB_CATEGORY_DIR_ENV]: "web-categories" }),
    ).toEqual(BUNDLED)
  })
})
