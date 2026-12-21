import { describe, expect, it } from "bun:test"
import path from "path"
import { z } from "zod"
import { ReleasePolicy } from "./release-policy"

const Manifest = z.object({
  scripts: z.record(z.string(), z.string()),
  contributes: z.object({
    configuration: z.object({
      properties: z.record(z.string(), z.object({ scope: z.string().optional(), markdownDescription: z.string() })),
    }),
  }),
})

const manifest = Manifest.parse(await Bun.file(path.join(import.meta.dir, "../../package.json")).json())
const properties = new Map(Object.entries(manifest.contributes.configuration.properties))

describe("launch settings in the extension manifest", () => {
  it("keeps every launch setting machine-scoped so a workspace cannot set it", () => {
    for (const key of ReleasePolicy.LAUNCH_SETTINGS) {
      expect({ key, scope: properties.get(`ellmgate.${key}`)?.scope }).toEqual({ key, scope: "machine" })
    }
  })

  it("tells the reader the launch settings only work in a development build", () => {
    for (const key of ReleasePolicy.LAUNCH_SETTINGS) {
      expect(properties.get(`ellmgate.${key}`)?.markdownDescription).toContain("development build")
    }
  })
})

describe("release VSIX contents", () => {
  it("does not build or bundle an engine, netproxy or terminal client when publishing", () => {
    expect(manifest.scripts["vscode:prepublish"]).not.toContain("bundle-engine")
  })

  it("leaves the developer bin folder out of the packaged extension", async () => {
    const ignored = (await Bun.file(path.join(import.meta.dir, "../../.vscodeignore")).text())
      .split("\n")
      .map((line) => line.trim())
    expect(ignored).toContain("bin/**")
  })

  it("leaves the developer .env and its example out of the packaged extension", async () => {
    const ignored = (await Bun.file(path.join(import.meta.dir, "../../.vscodeignore")).text())
      .split("\n")
      .map((line) => line.trim())
    expect(ignored).toContain(".env")
    expect(ignored).toContain(".env.*")
  })

  it("ships the licence and the generated third-party notices at the extension root", async () => {
    const root = path.join(import.meta.dir, "../..")
    const ignored = (await Bun.file(path.join(root, ".vscodeignore")).text()).split("\n").map((line) => line.trim())
    for (const file of ["licence.md", "THIRD_PARTY_NOTICES.txt"]) {
      expect(await Bun.file(path.join(root, file)).exists()).toBe(true)
      expect(ignored).not.toContain(file)
    }
    expect(ignored.some((line) => line.endsWith(".txt"))).toBe(false)
  })
})
