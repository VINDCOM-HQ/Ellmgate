import { describe, it, expect, beforeEach, afterEach } from "bun:test"
import { mkdir, writeFile, rm, rmdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { createScratchDir, removeScratchDir, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { seedBrandingFromDefaults } from "./seed-branding.mjs"

describe("seedBrandingFromDefaults", () => {
  let scratch: ScratchDir | undefined
  let root = ""

  beforeEach(async () => {
    scratch = await createScratchDir("branding-seed")
    root = scratch.path
    await mkdir(join(root, "branding-default"), { recursive: true })
    await mkdir(join(root, "branding"), { recursive: true })
    delete process.env.BRANDING_CUSTOM
  })

  afterEach(async () => {
    delete process.env.BRANDING_CUSTOM
    await removeScratchDir(scratch)
    scratch = undefined
    root = ""
  })

  it("copies defaults when asset version differs", async () => {
    await writeFile(join(root, "branding-default", ".asset-version"), "v2\n")
    await writeFile(join(root, "branding-default", "logo-light.svg"), "<svg>new</svg>")
    await writeFile(join(root, "branding", ".asset-version"), "v1\n")
    await writeFile(join(root, "branding", "logo-light.svg"), "<svg>old</svg>")

    await seedBrandingFromDefaults({
      appRoot: root,
      brandingDir: join(root, "branding"),
      defaultsDir: join(root, "branding-default"),
    })

    const synced = await readFile(join(root, "branding", "logo-light.svg"), "utf8")
    expect(synced).toBe("<svg>new</svg>")
  })

  it("skips sync when versions match", async () => {
    await writeFile(join(root, "branding-default", ".asset-version"), "v2\n")
    await writeFile(join(root, "branding-default", "logo-light.svg"), "<svg>new</svg>")
    await writeFile(join(root, "branding", ".asset-version"), "v2\n")
    await writeFile(join(root, "branding", "logo-light.svg"), "<svg>custom</svg>")

    await seedBrandingFromDefaults({
      appRoot: root,
      brandingDir: join(root, "branding"),
      defaultsDir: join(root, "branding-default"),
    })

    const unchanged = await readFile(join(root, "branding", "logo-light.svg"), "utf8")
    expect(unchanged).toBe("<svg>custom</svg>")
  })

  it("does not throw when branding dir is read-only", async () => {
    await writeFile(join(root, "branding-default", ".asset-version"), "v2\n")
    await writeFile(join(root, "branding-default", "logo-light.svg"), "<svg>new</svg>")
    await writeFile(join(root, "branding", ".asset-version"), "v1\n")
    await writeFile(join(root, "branding", "logo-light.svg"), "<svg>old</svg>")
    await rm(join(root, "branding", ".asset-version"))
    await rm(join(root, "branding", "logo-light.svg"))
    await rmdir(join(root, "branding"))
    await mkdir(join(root, "branding"), { recursive: true, mode: 0o555 })

    await expect(
      seedBrandingFromDefaults({
        appRoot: root,
        brandingDir: join(root, "branding"),
        defaultsDir: join(root, "branding-default"),
      }),
    ).resolves.toBeUndefined()
  })

  it("respects BRANDING_CUSTOM", async () => {
    process.env.BRANDING_CUSTOM = "1"
    await writeFile(join(root, "branding-default", ".asset-version"), "v2\n")
    await writeFile(join(root, "branding-default", "logo-light.svg"), "<svg>new</svg>")
    await writeFile(join(root, "branding", "logo-light.svg"), "<svg>old</svg>")

    await seedBrandingFromDefaults({
      appRoot: root,
      brandingDir: join(root, "branding"),
      defaultsDir: join(root, "branding-default"),
    })

    const unchanged = await readFile(join(root, "branding", "logo-light.svg"), "utf8")
    expect(unchanged).toBe("<svg>old</svg>")
  })
})
