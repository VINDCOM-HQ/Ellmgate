import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { createScratchDir, removeScratchDir, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import type { Artefact } from "./config"
import type { Component } from "./component"
import { renderArtefact, renderRepositoryNotice, wrap } from "./render"

const MIT_BODY = "Permission is hereby granted, free of charge.\n\nTHE SOFTWARE IS PROVIDED AS IS."

const ARTEFACT: Artefact = {
  id: "demo",
  title: "Demo image",
  output: "demo/THIRD_PARTY_NOTICES.txt",
  description: "Covers the demo image.",
  sources: [],
  vendored: [],
}

let dir: ScratchDir | undefined
let scratch = ""

beforeEach(async () => {
  dir = await createScratchDir("ellmgate-notices-render")
  scratch = dir.path
})

afterEach(async () => {
  await removeScratchDir(dir)
  dir = undefined
})

async function component(name: string, licence: string, files: Record<string, string>): Promise<Component> {
  const componentDir = path.join(scratch, name)
  await mkdir(componentDir)
  await Promise.all(Object.entries(files).map(([file, text]) => writeFile(path.join(componentDir, file), text)))
  return {
    ecosystem: "crate",
    name,
    version: "1.0.0",
    licence,
    repository: `https://example.test/${name}`,
    dir: componentDir,
    licenceFile: "",
  }
}

const templates = (id: string) => (id === "MIT" ? `MIT License\n\n${MIT_BODY}` : undefined)

describe("renderArtefact", () => {
  it("prints one licence body per text with each component's copyright lines", async () => {
    const alpha = await component("alpha", "MIT", { LICENSE: `MIT License\n\nCopyright (c) 2020 Alpha\n\n${MIT_BODY}` })
    const beta = await component("beta", "MIT", {
      "LICENSE.md": `MIT License\n\nCopyright (c) 2021 Beta\n\n${MIT_BODY}`,
    })
    const text = renderArtefact({
      artefact: ARTEFACT,
      components: [alpha, beta],
      vendored: [],
      overrides: {},
      templates,
      licences: ["licence.md"],
    })
    expect(text.match(/Permission is hereby granted/g)).toHaveLength(1)
    expect(text).toContain("  alpha 1.0.0\n      Copyright (c) 2020 Alpha\n  beta 1.0.0\n      Copyright (c) 2021 Beta")
    expect(text).toContain("  alpha 1.0.0  |  MIT  |  https://example.test/alpha")
    expect(text.endsWith("\n")).toBe(true)
  })

  it("falls back to the SPDX template when a component ships no licence file", async () => {
    const bare = await component("bare", "MIT", {})
    const text = renderArtefact({
      artefact: ARTEFACT,
      components: [bare],
      vendored: [],
      overrides: {},
      templates,
      licences: ["licence.md"],
    })
    expect(text).toContain(MIT_BODY)
  })

  it("refuses a component with no licence file and no template", async () => {
    const odd = await component("odd", "Odd-1.0", {})
    expect(() =>
      renderArtefact({
        artefact: ARTEFACT,
        components: [odd],
        vendored: [],
        overrides: {},
        templates,
        licences: ["licence.md"],
      }),
    ).toThrow("Odd-1.0")
  })

  it("applies an override for a component that declares nothing", async () => {
    const silent = await component("silent", "UNKNOWN", {})
    const overrides = { "crate:silent@1.0.0": { licence: "MIT", texts: ["MIT"], reason: "upstream README says MIT" } }
    const text = renderArtefact({
      artefact: ARTEFACT,
      components: [silent],
      vendored: [],
      overrides,
      templates,
      licences: ["licence.md"],
    })
    expect(text).toContain("  silent 1.0.0  |  MIT")
    expect(() =>
      renderArtefact({
        artefact: ARTEFACT,
        components: [silent],
        vendored: [],
        overrides: {},
        templates,
        licences: ["licence.md"],
      }),
    ).toThrow("override")
  })

  it("carries NOTICE files and vendored sections", async () => {
    const apache = await component("apache", "Apache-2.0", { LICENSE: "Apache terms", NOTICE: "Apache notice text" })
    const vendored = [{ id: "icons", title: "Icon set", text: "Files:\n  icons.ts\n\nISC terms" }]
    const text = renderArtefact({
      artefact: ARTEFACT,
      components: [apache],
      vendored,
      overrides: {},
      templates,
      licences: ["licence.md"],
    })
    expect(text).toContain("NOTICE 1, used by:\n  apache 1.0.0")
    expect(text).toContain("Apache notice text")
    expect(text).toContain("Icon set")
  })
})

describe("renderRepositoryNotice", () => {
  it("points at every artefact notice", () => {
    const text = renderRepositoryNotice([], [{ title: "Demo image", output: "demo/THIRD_PARTY_NOTICES.txt" }])
    expect(text).toContain("  demo/THIRD_PARTY_NOTICES.txt  (Demo image)")
  })
})

describe("wrap", () => {
  it("wraps at the requested width", () => {
    expect(wrap("aaa bbb ccc", 7)).toEqual(["aaa bbb", "ccc"])
  })
})
