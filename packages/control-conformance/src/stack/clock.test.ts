import { afterEach, describe, expect, it } from "bun:test"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { advanceClock, type ClockDriver, type ClockPart, pendingDriver } from "./clock"
import { clockDrivers } from "./clock-drivers"
import { conformanceFeatures, declaresFeature, featureTable, packageManifest, packageName } from "./features"
import { consoleClockFile, consoleEnv, gatewayBuildArgs, gatewayClockFile } from "./launch"
import { freshState } from "./state"
import { engineBuildArgs, engineClockFile, engineStateFolder, writeClockOffset } from "../engine/launch"

function scratch(): string {
  const dir = createScratchDirSync("conformance-clock-")
  dirs.push(dir)
  return dir.path
}

function cellWith(manifestPath: string, engineManifestPath: string, pkg?: string) {
  return {
    id: "community",
    description: "d",
    gateway: { manifest: "x", bin: "ellmgate-gateway" },
    licence: "community" as const,
    entitlement: false,
    sources: [],
    engine: {
      manifest: "y",
      bin: "ellmgate-engine",
      features: ["insecure-test-storage"],
      ...(pkg === undefined ? {} : { package: pkg }),
    },
    manifestPath,
    engineManifestPath,
  }
}

const dirs: ScratchDir[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) removeScratchDirSync(dir)
})

function recording(part: ClockPart, applied: string[]): ClockDriver {
  return {
    part,
    missing: null,
    apply: async (offsetMs) => {
      applied.push(`${part}:${offsetMs}`)
    },
  }
}

function store(start: number) {
  const saved: number[] = []
  return { saved, store: { offsetMs: () => saved.at(-1) ?? start, save: (offset: number) => saved.push(offset) } }
}

describe("stack clock", () => {
  it("moves the console, gateway and engine to the same absolute offset and keeps the total", async () => {
    const applied: string[] = []
    const drivers = [recording("engine", applied), recording("gateway", applied), recording("console", applied)]
    const { saved, store: clock } = store(1000)
    expect(await advanceClock(drivers, clock, 7_200_000)).toBe(7_201_000)
    expect(await advanceClock(drivers, clock, 1000)).toBe(7_202_000)
    expect(applied).toEqual([
      "console:7201000",
      "gateway:7201000",
      "engine:7201000",
      "console:7202000",
      "gateway:7202000",
      "engine:7202000",
    ])
    expect(saved).toEqual([7_201_000, 7_202_000])
  })

  it("moves nothing while any part has no clock, and names what is missing", async () => {
    const applied: string[] = []
    const { saved, store: clock } = store(0)
    const drivers = [recording("console", applied), pendingDriver("gateway", "not built with test-clock")]
    await expect(advanceClock(drivers, clock, 1000)).rejects.toThrow(
      "the engine has no clock driver; the gateway: not built with test-clock",
    )
    expect(applied).toEqual([])
    expect(saved).toEqual([])
    await expect(advanceClock([recording("console", applied)], clock, 0)).rejects.toThrow("only moves forward")
  })

  it("drives the console, gateway and engine through their offset files", async () => {
    const dir = scratch()
    const crate = join(dir, "engine.toml")
    writeFileSync(crate, ["[package]", 'name = "engine"', "[features]", "test-clock = []"].join("\n"))
    const stack = { dir, engines: new Map([["community", { url: "u", password: "p", workspace: "w" }]]) }
    const drivers = clockDrivers(stack, cellWith(crate, crate))
    expect(drivers.map((driver) => [driver.part, driver.missing !== null])).toEqual([
      ["console", false],
      ["gateway", false],
      ["engine", false],
    ])
    await drivers[0]?.apply(5000)
    await drivers[1]?.apply(6000)
    await drivers[2]?.apply(7_200_000)
    expect(readFileSync(gatewayClockFile(dir), "utf8")).toBe("6000")
    expect(readFileSync(consoleClockFile(dir), "utf8")).toBe("5000")
    expect(readFileSync(engineClockFile(dir, "community"), "utf8")).toBe("7200000")
    const without = join(dir, "plain.toml")
    writeFileSync(without, ["[package]", 'name = "engine"'].join("\n"))
    expect(clockDrivers(stack, cellWith(crate, without))[2]?.missing).toContain("declares no test-clock feature")
    expect(clockDrivers(stack, cellWith(without, crate))[1]?.missing).toContain("declares no test-clock feature")
  })

  it("gives the console the offset file only when the stack names one", () => {
    const state = freshState({})
    expect(consoleEnv(state, null, "/s/clock/console-offset-ms").ELLMGATE_TEST_CLOCK_OFFSET_FILE).toBe(
      "/s/clock/console-offset-ms",
    )
    expect(consoleEnv(state).ELLMGATE_TEST_CLOCK_OFFSET_FILE).toBeUndefined()
  })

  it("keeps the engine offset file inside the engine state folder and writes whole milliseconds only", () => {
    expect(engineStateFolder("/p", "win32")).toBe(join("/p", "home", "AppData", "Local", "Ellmgate", "state"))
    expect(engineStateFolder("/p", "linux")).toBe(join("/p", "home", ".local", "share", "ellmgate", "state"))
    const file = join(scratch(), "deep", "offset")
    writeClockOffset(file, 0)
    expect(readFileSync(file, "utf8")).toBe("0")
    expect(() => writeClockOffset(file, -1)).toThrow("whole number")
    expect(() => writeClockOffset(file, 1.5)).toThrow("whole number")
  })
})

const MANIFEST = [
  "[package]",
  'name = "gateway"',
  "",
  "[features]",
  'default = ["a"]',
  "test-clock = []",
  '"quoted-feature" = []',
  "",
  "[dependencies]",
  'test-clock-dep = "1"',
].join("\n")

describe("conformance build features", () => {
  it("reads only the features table of a manifest", () => {
    expect(featureTable(MANIFEST)).toEqual(["default", "test-clock", "quoted-feature"])
    expect(featureTable('[package]\nname = "x"')).toEqual([])
  })

  it("adds test-clock to gateway and engine builds only when the crate declares it", () => {
    const dir = createScratchDirSync("conformance-features-")
    dirs.push(dir)
    const withClock = join(dir.path, "with.toml")
    const without = join(dir.path, "without.toml")
    writeFileSync(withClock, MANIFEST)
    writeFileSync(without, '[package]\nname = "engine"\n[features]\ninsecure-test-storage = []\n')
    expect(declaresFeature(withClock, "test-clock")).toBe(true)
    expect(declaresFeature(join(dir.path, "missing.toml"), "test-clock")).toBe(false)
    expect(conformanceFeatures(without, ["insecure-test-storage"])).toEqual(["insecure-test-storage"])
    expect(conformanceFeatures(withClock, ["test-clock"])).toEqual(["test-clock"])
    const cell = cellWith(withClock, without)
    expect(gatewayBuildArgs(cell).slice(-2)).toEqual(["--features", "test-clock"])
    expect(engineBuildArgs(cell).slice(-2)).toEqual(["--features", "insecure-test-storage"])
    expect(gatewayBuildArgs({ ...cell, manifestPath: without })).not.toContain("--features")
  })

  it("finds a workspace member's own manifest for a cell that names a package", () => {
    const root = scratch()
    const workspace = join(root, "Cargo.toml")
    writeFileSync(workspace, ["[workspace]", 'members = ["crates/*"]'].join("\n"))
    mkdirSync(join(root, "crates", "engine"), { recursive: true })
    mkdirSync(join(root, "crates", "other"), { recursive: true })
    writeFileSync(join(root, "crates", "other", "Cargo.toml"), ["[package]", 'name = "other"'].join("\n"))
    writeFileSync(
      join(root, "crates", "engine", "Cargo.toml"),
      ["[package]", 'name = "ellmgate-engine"', "[features]", "test-clock = []"].join("\n"),
    )
    expect(packageName(["[package]", 'version = "1"', 'name = "x"', "[dependencies]", 'name = "y"'].join("\n"))).toBe(
      "x",
    )
    expect(packageManifest(workspace, "ellmgate-engine")).toBe(join(root, "crates", "engine", "Cargo.toml"))
    expect(packageManifest(workspace, undefined)).toBe(workspace)
    expect(engineBuildArgs(cellWith(workspace, workspace, "ellmgate-engine")).slice(-2)).toEqual([
      "--features",
      "insecure-test-storage,test-clock",
    ])
  })
})
