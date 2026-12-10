import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { createScratchDir, removeScratchDir, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { communityCatalogue, generateNotices, readNoticesConfig, staleOutputs, vendoredSections } from "./index"

let dir: ScratchDir | undefined
let root = ""

const CONFIG = {
  repository: { output: "THIRD_PARTY_LICENSES", vendored: ["icons"] },
  vendored: { icons: { title: "Icon set", paths: ["assets/icons.svg"] } },
  artefacts: [
    {
      id: "image",
      title: "Demo image",
      output: "image/THIRD_PARTY_NOTICES.txt",
      description: "Covers the demo image.",
      sources: [],
      vendored: ["icons"],
    },
  ],
}

async function put(relative: string, text: string): Promise<void> {
  await mkdir(path.dirname(path.join(root, relative)), { recursive: true })
  await writeFile(path.join(root, relative), text)
}

beforeEach(async () => {
  dir = await createScratchDir("ellmgate-notices-index")
  root = dir.path
  await put("release/notices/artefacts.json", JSON.stringify(CONFIG))
  await put("release/notices/vendored/icons.txt", "ISC terms\r\n")
  await put("assets/icons.svg", "<svg/>")
})

afterEach(async () => {
  await removeScratchDir(dir)
  dir = undefined
})

describe("generateNotices", () => {
  it("writes the repository notice and each artefact notice", async () => {
    const outputs = await generateNotices(root)
    expect(outputs.map((output) => output.path)).toEqual(["THIRD_PARTY_LICENSES", "image/THIRD_PARTY_NOTICES.txt"])
    expect(outputs[1]?.content).toContain("Files:\n  assets/icons.svg\n\nISC terms")
  })

  it("reports missing and outdated files and accepts current ones", async () => {
    const outputs = await generateNotices(root)
    expect(staleOutputs(root, outputs)).toEqual(["THIRD_PARTY_LICENSES", "image/THIRD_PARTY_NOTICES.txt"])
    await Promise.all(outputs.map((output) => put(output.path, output.content.replace(/\n/g, "\r\n"))))
    expect(staleOutputs(root, outputs)).toEqual([])
    await put("image/THIRD_PARTY_NOTICES.txt", "edited by hand\n")
    expect(staleOutputs(root, outputs)).toEqual(["image/THIRD_PARTY_NOTICES.txt"])
  })
})

describe("vendored entries", () => {
  it("refuses credits for files that no longer exist", async () => {
    const config = await readNoticesConfig(root)
    const stale = { ...config, vendored: { icons: { title: "Icon set", paths: ["assets/gone.svg"] } } }
    expect(() => vendoredSections(root, communityCatalogue(stale), ["icons"])).toThrow("assets/gone.svg")
  })

  it("refuses an artefact that names an unknown vendored entry", async () => {
    await put(
      "release/notices/artefacts.json",
      JSON.stringify({ ...CONFIG, artefacts: [{ ...CONFIG.artefacts[0], vendored: ["missing"] }] }),
    )
    expect(readNoticesConfig(root)).rejects.toThrow("missing")
  })

  it("refuses paths that leave the repository", async () => {
    await put(
      "release/notices/artefacts.json",
      JSON.stringify({ ...CONFIG, vendored: { icons: { title: "Icon set", paths: ["../outside"] } } }),
    )
    expect(readNoticesConfig(root)).rejects.toThrow("repo-relative")
  })
})

describe("Enterprise artefacts", () => {
  const ENTERPRISE = {
    licence: "corp/licence_enterprise.md",
    artefacts: [
      {
        id: "corp-image",
        title: "Demo Enterprise image",
        output: "corp/image/THIRD_PARTY_NOTICES.txt",
        description: "Covers the demo Enterprise image.",
        sources: [],
        vendored: ["icons"],
      },
    ],
  }

  async function withEnterprise(value: unknown): Promise<void> {
    await put("editions.json", JSON.stringify({ enterpriseRoot: "corp" }))
    await put("corp/release/notices/artefacts.ee.json", JSON.stringify(value))
    await put("corp/licence_enterprise.md", "Enterprise terms\n")
  }

  it("appends the Enterprise list without naming it in the repository notice", async () => {
    await withEnterprise(ENTERPRISE)
    const outputs = await generateNotices(root)
    expect(outputs.map((output) => output.path)).toEqual([
      "THIRD_PARTY_LICENSES",
      "image/THIRD_PARTY_NOTICES.txt",
      "corp/image/THIRD_PARTY_NOTICES.txt",
    ])
    expect(outputs[0]?.content).not.toContain("Demo Enterprise image")
    expect(outputs[1]?.content).toContain("licensed under the terms in licence.md. The third-party")
    expect(outputs[2]?.content).toContain("Demo Enterprise image")
    expect(outputs[2]?.content).toContain("licence.md and\ncorp/licence_enterprise.md")
  })

  it("refuses an Enterprise licence file that is missing or outside the Enterprise root", async () => {
    await withEnterprise({ ...ENTERPRISE, licence: "corp/missing.md" })
    expect(generateNotices(root)).rejects.toThrow("corp/missing.md")
    await withEnterprise({ ...ENTERPRISE, licence: "licence.md" })
    expect(generateNotices(root)).rejects.toThrow("outside corp/")
  })

  it("selects Enterprise artefacts with only", async () => {
    await withEnterprise(ENTERPRISE)
    const outputs = await generateNotices(root, { only: ["corp-image"] })
    expect(outputs.map((output) => output.path)).toEqual(["corp/image/THIRD_PARTY_NOTICES.txt"])
  })

  it("generates only the Community list when the Enterprise root is absent", async () => {
    await put("editions.json", JSON.stringify({ enterpriseRoot: "corp" }))
    const outputs = await generateNotices(root)
    expect(outputs.map((output) => output.path)).toEqual(["THIRD_PARTY_LICENSES", "image/THIRD_PARTY_NOTICES.txt"])
  })

  it("refuses an Enterprise notice written outside the Enterprise root", async () => {
    await withEnterprise({
      ...ENTERPRISE,
      artefacts: [{ ...ENTERPRISE.artefacts[0], output: "packages/x/THIRD_PARTY_NOTICES.txt" }],
    })
    expect(generateNotices(root)).rejects.toThrow("corp/")
  })

  it("refuses an id the Community list already uses", async () => {
    await withEnterprise({ ...ENTERPRISE, artefacts: [{ ...ENTERPRISE.artefacts[0], id: "image" }] })
    expect(generateNotices(root)).rejects.toThrow("image")
  })

  it("refuses an unknown vendored entry", async () => {
    await withEnterprise({ ...ENTERPRISE, artefacts: [{ ...ENTERPRISE.artefacts[0], vendored: ["missing"] }] })
    expect(generateNotices(root)).rejects.toThrow("missing")
  })

  const FONTS = { fonts: { title: "Embedded fonts", paths: ["corp/fonts/a.ttf"] } }

  it("carries Enterprise vendored entries with their text from the Enterprise root", async () => {
    await withEnterprise({
      ...ENTERPRISE,
      vendored: FONTS,
      artefacts: [{ ...ENTERPRISE.artefacts[0], vendored: ["icons", "fonts"] }],
    })
    await put("corp/fonts/a.ttf", "font")
    await put("corp/release/notices/vendored/fonts.txt", "OFL terms\n")
    const outputs = await generateNotices(root)
    expect(outputs[2]?.content).toContain("Files:\n  corp/fonts/a.ttf\n\nOFL terms")
    expect(outputs[2]?.content).toContain("ISC terms")
    expect(outputs[0]?.content).not.toContain("OFL terms")
    expect(outputs[1]?.content).not.toContain("OFL terms")
  })

  it("refuses Enterprise vendored text that is missing", async () => {
    await withEnterprise({ ...ENTERPRISE, vendored: FONTS, artefacts: [{ ...ENTERPRISE.artefacts[0], vendored: ["fonts"] }] })
    await put("corp/fonts/a.ttf", "font")
    expect(generateNotices(root)).rejects.toThrow("corp/release/notices/vendored/fonts.txt")
  })

  it("refuses an Enterprise vendored entry outside the Enterprise root or reusing a Community id", async () => {
    await withEnterprise({ ...ENTERPRISE, vendored: { fonts: { title: "Fonts", paths: ["assets/icons.svg"] } } })
    expect(generateNotices(root)).rejects.toThrow("outside corp/")
    await withEnterprise({ ...ENTERPRISE, vendored: { icons: { title: "Icons", paths: ["corp/fonts/a.ttf"] } } })
    expect(generateNotices(root)).rejects.toThrow("icons is already a Community vendored entry")
  })
})
