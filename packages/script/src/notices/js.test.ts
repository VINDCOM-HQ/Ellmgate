import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { createScratchDir, removeScratchDir, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { collectJs, packageDir } from "./js"

let dir: ScratchDir | undefined
let root = ""

async function install(relative: string, manifest: Record<string, unknown>, files: Record<string, string> = {}) {
  const target = path.join(root, relative)
  await mkdir(target, { recursive: true })
  await writeFile(path.join(target, "package.json"), JSON.stringify(manifest))
  await Promise.all(Object.entries(files).map(([name, text]) => writeFile(path.join(target, name), text)))
}

beforeEach(async () => {
  dir = await createScratchDir("ellmgate-notices-js")
  root = dir.path
})

afterEach(async () => {
  await removeScratchDir(dir)
  dir = undefined
})

const pkg = (name: string, version: string) => ({ key: name, name, version, workspace: "", meta: {} })

describe("packageDir", () => {
  it("finds a package in the isolated store, including hashed entries", async () => {
    await install("node_modules/.bun/@scope+kit@2.0.0+abc/node_modules/@scope/kit", { version: "2.0.0" })
    expect(packageDir(root, pkg("@scope/kit", "2.0.0"))).toContain(path.join("@scope+kit@2.0.0+abc", "node_modules"))
  })

  it("falls back to a hoisted install of the same version", async () => {
    await install("node_modules/left", { version: "1.0.0" })
    expect(packageDir(root, pkg("left", "1.0.0"))).toBe(path.join(root, "node_modules", "left"))
  })

  it("refuses an installed package with another version", async () => {
    await install("node_modules/left", { version: "1.0.1" })
    expect(() => packageDir(root, pkg("left", "1.0.0"))).toThrow("bun install")
  })
})

describe("collectJs", () => {
  it("reads licence and repository from each installed package", async () => {
    const lock = {
      lockfileVersion: 1,
      workspaces: { "": { name: "root", dependencies: { left: "1.0.0" } } },
      packages: { left: ["left@1.0.0", "", {}, "sha512-a"] },
    }
    await writeFile(path.join(root, "bun.lock"), JSON.stringify(lock))
    await install("node_modules/left", {
      version: "1.0.0",
      license: { type: "MIT" },
      repository: { url: "git+https://github.com/example/left.git" },
    })
    const components = await collectJs(
      { kind: "js", lockRoot: ".", workspace: "", dependencies: true, bundledDev: [], only: [], shallow: [] },
      { root, excludedWorkspacePrefixes: ["vendor"] },
    )
    expect(
      components.map(({ name, version, licence, repository }) => ({ name, version, licence, repository })),
    ).toEqual([{ name: "left", version: "1.0.0", licence: "MIT", repository: "https://github.com/example/left" }])
  })
})
