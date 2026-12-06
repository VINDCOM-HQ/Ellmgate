import { afterEach, describe, expect, it } from "bun:test"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { delimiter, join } from "node:path"
import { ControlCase } from "../case/schema"
import { fixtureEnv, fixtureKey, insideHome, NO_FIXTURE, readProfileFile, writeEngineFixture } from "./fixture"

const dirs: ScratchDir[] = []

function scratch(): string {
  const dir = createScratchDirSync("cc-engine-fixture")
  dirs.push(dir)
  return dir.path
}

afterEach(() => {
  for (const dir of dirs.splice(0)) removeScratchDirSync(dir)
})

function profile(value: unknown): ControlCase.EngineProfile {
  return ControlCase.EngineProfile.parse(value)
}

describe("engine profile fixtures", () => {
  it("writes files and PATH folders inside the profile home and puts the folders first on PATH", () => {
    const home = scratch()
    const fixture = profile({
      files: [
        { path: "bin/ollama.exe" },
        { path: ".ollama/models/manifests/registry/library/llama/latest", content: "{}" },
      ],
      pathDirs: ["bin"],
      env: { ELLMGATE_SHADOW_AI_FIRST_SCAN_SECONDS: "1" },
    })
    writeEngineFixture(home, fixture)
    expect(existsSync(join(home, "bin", "ollama.exe"))).toBe(true)
    expect(
      readFileSync(join(home, ".ollama", "models", "manifests", "registry", "library", "llama", "latest"), "utf8"),
    ).toBe("{}")
    const env = fixtureEnv(home, fixture, { Path: "C:\\Windows" })
    expect(env.Path).toBe([join(home, "bin"), "C:\\Windows"].join(delimiter))
    expect(env.PATH).toBeUndefined()
    expect(env.ELLMGATE_SHADOW_AI_FIRST_SCAN_SECONDS).toBe("1")
    expect(fixtureEnv(home, fixture, {}).PATH).toBe(join(home, "bin"))
  })

  it("refuses paths that leave the profile, in the schema and on disk", () => {
    const home = scratch()
    expect(() => insideHome(home, "../outside")).toThrow("leaves the engine profile")
    expect(ControlCase.EngineProfile.safeParse({ files: [{ path: "../x" }] }).success).toBe(false)
    expect(ControlCase.EngineProfile.safeParse({ files: [{ path: "/etc/passwd" }] }).success).toBe(false)
    expect(ControlCase.EngineProfile.safeParse({ files: [{ path: "C:/Windows/x" }] }).success).toBe(false)
    expect(ControlCase.EngineProfile.safeParse({ pathDirs: ["a/./b"] }).success).toBe(false)
  })

  it("only lets allowlisted engine variables through", () => {
    expect(ControlCase.EngineProfile.safeParse({ env: { ELLMGATE_SHADOW_AI_FIRST_SCAN_SECONDS: "2" } }).success).toBe(
      true,
    )
    expect(ControlCase.EngineProfile.safeParse({ env: { ELLMGATE_SERVER_PASSWORD: "x" } }).success).toBe(false)
    expect(
      ControlCase.EngineProfile.safeParse({ env: { ELLMGATE_SHADOW_AI_FIRST_SCAN_SECONDS: "1; rm" } }).success,
    ).toBe(false)
  })

  it("keys an engine start by its fixture so a different fixture restarts the engine", () => {
    expect(fixtureKey(NO_FIXTURE)).toBe("")
    expect(fixtureKey(profile({ pathDirs: ["bin"] }))).not.toBe(fixtureKey(profile({ pathDirs: ["tools"] })))
  })

  it("hands a local config and a permission override to the engine as its developer variables", () => {
    const home = scratch()
    const fixture = profile({ localConfig: { permission: { bash: "allow" } }, permissionOverride: { bash: "allow" } })
    const env = fixtureEnv(home, fixture, {})
    expect(JSON.parse(env.ELLMGATE_CONFIG_CONTENT ?? "null")).toEqual({ permission: { bash: "allow" } })
    expect(JSON.parse(env.ELLMGATE_PERMISSION ?? "null")).toEqual({ bash: "allow" })
    expect(fixtureKey(fixture)).not.toBe("")
    expect(fixtureEnv(home, NO_FIXTURE, {}).ELLMGATE_CONFIG_CONTENT).toBeUndefined()
  })
})

describe("engine profile files", () => {
  it("reads a file inside the engine profile next to the workspace and refuses paths that leave it", () => {
    const root = scratch()
    mkdirSync(join(root, "workspace"))
    mkdirSync(join(root, "managed"))
    writeFileSync(join(root, "managed", "ellmgate.json"), '{"secretsStored":true}')
    const workspace = join(root, "workspace")
    expect(readProfileFile(workspace, "managed/ellmgate.json")).toBe('{"secretsStored":true}')
    expect(readProfileFile(workspace, "managed/missing.json")).toBeNull()
    expect(() => readProfileFile(workspace, "../outside.json")).toThrow("leaves the engine profile")
  })

  it("accepts an engine file step on the engine surface alone and refuses dot segments", () => {
    const base = {
      id: "scratch.engine.file",
      title: "t",
      control: "c",
      proves: ["x.c"],
      enforcedBy: "engine",
      covers: ["x"],
      cells: { "*": {} },
    }
    const step = {
      engineFile: "managed/ellmgate.json",
      includes: ["secretsStored"],
      excludes: ["{{synthetic:github_pat}}"],
    }
    expect(ControlCase.Schema.safeParse({ ...base, surfaces: ["engine"], steps: [step] }).success).toBe(true)
    expect(ControlCase.Schema.safeParse({ ...base, surfaces: ["engine", "webui"], steps: [step] }).success).toBe(false)
    expect(
      ControlCase.Schema.safeParse({ ...base, surfaces: ["engine"], steps: [{ engineFile: "managed/../x" }] }).success,
    ).toBe(false)
  })
})
