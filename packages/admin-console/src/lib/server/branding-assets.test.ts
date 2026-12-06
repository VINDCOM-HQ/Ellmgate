import { describe, it, expect, beforeEach, afterEach } from "bun:test"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { createScratchDir, removeScratchDir, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { readBrandingAsset, primaryBrandingDir, defaultBrandingDir } from "./branding-assets"

describe("branding-assets", () => {
  const originalBrandingDir = process.env.BRANDING_DIR
  const originalCustom = process.env.BRANDING_CUSTOM
  const originalCwd = process.cwd()
  let scratch: ScratchDir | undefined
  let root = ""

  beforeEach(async () => {
    scratch = await createScratchDir("branding-read")
    root = scratch.path
    await mkdir(join(root, "branding"), { recursive: true })
    await mkdir(join(root, "branding-default"), { recursive: true })
    delete process.env.BRANDING_CUSTOM
    process.env.BRANDING_DIR = join(root, "branding")
    process.chdir(root)
  })

  afterEach(async () => {
    process.chdir(originalCwd)
    if (originalBrandingDir === undefined) {
      delete process.env.BRANDING_DIR
    } else {
      process.env.BRANDING_DIR = originalBrandingDir
    }
    if (originalCustom === undefined) {
      delete process.env.BRANDING_CUSTOM
    } else {
      process.env.BRANDING_CUSTOM = originalCustom
    }
    await removeScratchDir(scratch)
    scratch = undefined
    root = ""
  })

  it("prefers image defaults when primary asset version is stale", async () => {
    await writeFile(join(root, "branding", ".asset-version"), "v1\n")
    await writeFile(join(root, "branding", "logo-light.svg"), "<svg>old</svg>")
    await writeFile(join(root, "branding-default", ".asset-version"), "v2\n")
    await writeFile(join(root, "branding-default", "logo-light.svg"), "<svg>new</svg>")

    const data = await readBrandingAsset("logo-light.svg")
    expect(data?.toString("utf8")).toBe("<svg>new</svg>")
    expect(primaryBrandingDir()).toBe(join(root, "branding"))
    expect(defaultBrandingDir()).toBe(join(root, "branding-default"))
  })

  it("uses primary assets when versions match", async () => {
    await writeFile(join(root, "branding", ".asset-version"), "v2\n")
    await writeFile(join(root, "branding", "logo-light.svg"), "<svg>custom</svg>")
    await writeFile(join(root, "branding-default", ".asset-version"), "v2\n")
    await writeFile(join(root, "branding-default", "logo-light.svg"), "<svg>default</svg>")

    const data = await readBrandingAsset("logo-light.svg")
    expect(data?.toString("utf8")).toBe("<svg>custom</svg>")
  })
})
