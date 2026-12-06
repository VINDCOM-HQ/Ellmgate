import { afterEach, describe, expect, it } from "bun:test"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  bareFeature,
  cargoBinaryOutputs,
  featureKey,
  fileContains,
  guardFeatureProbe,
  markerFeatureProbe,
  verifiedBuild,
  verifiedBuildPath,
} from "./verified-build"

const dirs: ScratchDir[] = []

function scratch(): string {
  const dir = createScratchDirSync("cc-verified-build")
  dirs.push(dir)
  return dir.path
}

afterEach(() => {
  for (const dir of dirs.splice(0)) removeScratchDirSync(dir)
})

describe("feature-specific build locations", () => {
  it("names a build by its bare, sorted features so different feature sets never share a copy", () => {
    expect(bareFeature("ellmgate-engine/insecure-test-storage")).toBe("insecure-test-storage")
    expect(featureKey(["test-clock", "ellmgate-engine/insecure-test-storage", "test-clock"])).toBe(
      "insecure-test-storage+test-clock",
    )
    expect(featureKey([])).toBe("default")
    expect(verifiedBuildPath("/state", "ellmgate-engine", ["test-clock"], "win32")).toBe(
      join("/state", "builds", "ellmgate-engine-test-clock", "ellmgate-engine.exe"),
    )
    expect(verifiedBuildPath("/state", "ellmgate-engine", [], "linux")).toBe(
      join("/state", "builds", "ellmgate-engine-default", "ellmgate-engine"),
    )
  })

  it("lists the uplifted binary and the linked deps binaries cargo checks for freshness", () => {
    const target = scratch()
    const deps = join(target, "debug", "deps")
    mkdirSync(deps, { recursive: true })
    for (const name of [
      "ellmgate_engine.exe",
      "ellmgate_engine.pdb",
      "ellmgate_engine-0123456789abcdef",
      "ellmgate_engine-0123456789abcdef.d",
      "libellmgate_engine-0123456789abcdef.rlib",
      "ellmgate_engine_enterprise.exe",
    ])
      writeFileSync(join(deps, name), "x")
    expect(cargoBinaryOutputs(target, "ellmgate-engine", "win32")).toEqual([
      join(target, "debug", "ellmgate-engine.exe"),
      join(deps, "ellmgate_engine.exe"),
    ])
    expect(cargoBinaryOutputs(target, "ellmgate-engine", "linux")).toEqual([
      join(target, "debug", "ellmgate-engine"),
      join(deps, "ellmgate_engine-0123456789abcdef"),
    ])
  })
})

describe("verifiedBuild", () => {
  function fixture(root: string) {
    const target = join(root, "target", "debug", "bin.exe")
    const stale = join(root, "target", "debug", "deps", "bin.exe")
    mkdirSync(join(root, "target", "debug", "deps"), { recursive: true })
    return { target, stale, copyTo: join(root, "state", "builds", "bin-test-clock", "bin.exe") }
  }

  it("copies the build to its own location and returns it when the copy has every feature", () => {
    const paths = fixture(scratch())
    const builds: string[] = []
    const result = verifiedBuild({
      label: "bin",
      targetBinary: paths.target,
      staleOutputs: () => [paths.stale],
      copyTo: paths.copyTo,
      build: () => {
        builds.push("built")
        writeFileSync(paths.target, "with test-clock")
      },
      missingFeatures: (binary) => (readFileSync(binary, "utf8").includes("test-clock") ? [] : ["test-clock"]),
    })
    expect(result).toBe(paths.copyTo)
    expect(readFileSync(paths.copyTo, "utf8")).toBe("with test-clock")
    expect(builds).toHaveLength(1)
  })

  it("removes the outputs another build replaced and builds again when the copy lacks a feature", () => {
    const paths = fixture(scratch())
    writeFileSync(paths.stale, "without")
    const outputs = ["without", "with test-clock"]
    const seenStale: boolean[] = []
    const result = verifiedBuild({
      label: "bin",
      targetBinary: paths.target,
      staleOutputs: () => [paths.stale],
      copyTo: paths.copyTo,
      build: () => {
        seenStale.push(existsSync(paths.stale))
        writeFileSync(paths.target, outputs.shift() ?? "")
      },
      missingFeatures: (binary) => (readFileSync(binary, "utf8").includes("test-clock") ? [] : ["test-clock"]),
    })
    expect(readFileSync(result, "utf8")).toBe("with test-clock")
    expect(seenStale).toEqual([true, false])
  })

  it("fails with the missing features after the last attempt and leaves no unverified copy", () => {
    const paths = fixture(scratch())
    const run = () =>
      verifiedBuild(
        {
          label: "ellmgate-engine",
          targetBinary: paths.target,
          staleOutputs: () => [paths.stale],
          copyTo: paths.copyTo,
          build: () => writeFileSync(paths.target, "without"),
          missingFeatures: () => ["test-clock"],
        },
        2,
      )
    expect(run).toThrow(/ellmgate-engine build still lacks test-clock after 2 builds/)
    expect(existsSync(paths.copyTo)).toBe(false)
  })

  it("fails when cargo reports success without writing the binary", () => {
    const paths = fixture(scratch())
    expect(() =>
      verifiedBuild({
        label: "bin",
        targetBinary: paths.target,
        staleOutputs: () => [],
        copyTo: paths.copyTo,
        build: () => undefined,
        missingFeatures: () => [],
      }),
    ).toThrow(/does not exist/)
  })
})

describe("feature probes", () => {
  it("finds a marker anywhere in a binary, including across a read chunk boundary", () => {
    const root = scratch()
    const marker = "ELLMGATE_TEST_CLOCK_OFFSET_FILE"
    const boundary = 8 * 1024 * 1024 - 10
    const straddling = Buffer.concat([Buffer.alloc(boundary, 0), Buffer.from(marker), Buffer.alloc(64, 0)])
    writeFileSync(join(root, "straddling"), straddling)
    writeFileSync(join(root, "absent"), Buffer.alloc(boundary + 64, 0))
    writeFileSync(join(root, "small"), `abc${marker}`)
    expect(fileContains(join(root, "straddling"), marker)).toBe(true)
    expect(fileContains(join(root, "absent"), marker)).toBe(false)
    expect(fileContains(join(root, "small"), marker)).toBe(true)
  })

  it("reports only the marked features a binary lacks", () => {
    const root = scratch()
    writeFileSync(join(root, "with"), "...ELLMGATE_TEST_CLOCK_OFFSET_FILE...")
    writeFileSync(join(root, "without"), "...nothing...")
    const probe = markerFeatureProbe({ "test-clock": "ELLMGATE_TEST_CLOCK_OFFSET_FILE" }, ["test-clock", "other"])
    expect(probe(join(root, "with"))).toEqual([])
    expect(probe(join(root, "without"))).toEqual(["test-clock"])
  })

  it("runs the binary once per guarded feature with that feature's guard set and reports the refusals", () => {
    const root = scratch()
    const script = join(root, "fake-engine.ts")
    writeFileSync(
      script,
      [
        "const built = (process.env.FAKE_BUILT ?? '').split(',')",
        "if (process.env.REQUIRE_A === '1' && !built.includes('a')) process.exit(1)",
        "if (process.env.REQUIRE_B === '1' && !built.includes('b')) process.exit(1)",
        "if (process.env.HOME !== process.cwd()) process.exit(2)",
        "",
      ].join("\n"),
    )
    const probe = (built: string) =>
      guardFeatureProbe({
        guards: { a: () => ({ REQUIRE_A: "1", FAKE_BUILT: built }), b: () => ({ REQUIRE_B: "1", FAKE_BUILT: built }) },
        wanted: ["pkg/a", "b", "unguarded"],
        probeDir: join(root, "probe"),
        args: ["--no-env-file", script],
        homeEnv: (dir) => ({ HOME: dir }),
      })(process.execPath)
    expect(probe("a,b")).toEqual([])
    expect(probe("a")).toEqual(["b"])
    expect(probe("")).toEqual(["a", "b"])
    expect(existsSync(join(root, "probe", "a"))).toBe(true)
    expect(existsSync(join(root, "probe", "unguarded"))).toBe(false)
  })
})
