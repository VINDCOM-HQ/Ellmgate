import { describe, expect, it } from "bun:test"
import { utimesSync, writeFileSync } from "node:fs"
import { createScratchDirSync, removeScratchDirSync } from "../packages/platform-core/src/testing/scratch-dir"
import { join } from "node:path"
import {
  buildEnvironment,
  cargoFlags,
  developmentBuild,
  executable,
  hostTarget,
  injectedByCargo,
  isCurrent,
  outputDir,
} from "./dev-sidecars"

const ROOT = join(import.meta.dir, "..")
const read = (relative: string) => Bun.file(join(ROOT, relative)).text()
const HOST = "x86_64-unknown-linux-gnu"

describe("dev sidecar build settings", () => {
  it("maps each supported host to its Rust target", () => {
    expect(hostTarget("win32", "x64")).toBe("x86_64-pc-windows-msvc")
    expect(hostTarget("darwin", "arm64")).toBe("aarch64-apple-darwin")
    expect(hostTarget("linux", "x64")).toBe(HOST)
    expect(() => hostTarget("win32", "arm64")).toThrow("no development sidecars")
  })

  it("builds the host target without --target so every dev flow shares one set of artefacts", () => {
    expect(cargoFlags({ target: HOST, profile: "debug" }, HOST)).toEqual([])
    expect(cargoFlags({ target: HOST, profile: "release" }, HOST)).toEqual(["--release"])
    expect(cargoFlags({ target: "aarch64-unknown-linux-gnu", profile: "debug" }, HOST)).toEqual([
      "--target",
      "aarch64-unknown-linux-gnu",
    ])
    expect(outputDir("/t", { target: HOST, profile: "debug" }, HOST)).toBe(join("/t", "debug"))
    expect(outputDir("/t", { target: "aarch64-unknown-linux-gnu", profile: "debug" }, HOST)).toBe(
      join("/t", "aarch64-unknown-linux-gnu", "debug"),
    )
    expect(developmentBuild(HOST)).toEqual({ target: HOST, profile: "debug" })
  })

  it("names Windows executables only for Windows targets", () => {
    expect(executable("bin/ellmgate-engine", "x86_64-pc-windows-msvc")).toBe("bin/ellmgate-engine.exe")
    expect(executable("bin/ellmgate-engine.exe", "x86_64-pc-windows-msvc")).toBe("bin/ellmgate-engine.exe")
    expect(executable("bin/ellmgate-engine", HOST)).toBe("bin/ellmgate-engine")
  })

  it("drops what a surrounding cargo or rustup injected, so a nested call cannot change fingerprints", () => {
    const inherited = {
      PATH: "/usr/bin",
      CARGO_HOME: "/home/dev/.cargo",
      CARGO_BUILD_JOBS: "2",
      CARGO_HTTP_PROXY: "http://proxy.example:3128",
      INCLUDE: "C:\\sdk\\include",
      CARGO: "/rustup/cargo",
      CARGO_MANIFEST_DIR: "/repo/packages/ellmgate-tui/crates/ellmgate-tui",
      CARGO_PKG_NAME: "ellmgate-tui",
      CARGO_CFG_TARGET_OS: "linux",
      CARGO_FEATURE_DEFAULT: "1",
      CARGO_ENCODED_RUSTFLAGS: "",
      CARGO_MAKEFLAGS: "-j --jobserver-fds=3,4",
      CARGO_TARGET_DIR: "/elsewhere",
      DEP_RING_INCLUDE: "/x",
      OUT_DIR: "/repo/target/debug/build/x/out",
      RUSTC: "/rustup/1.93/rustc",
      RUSTUP_TOOLCHAIN: "1.93-x86_64-unknown-linux-gnu",
      UNSET: undefined,
    }
    expect(buildEnvironment(inherited, "/repo/packages/ellmgate-engine/target")).toEqual({
      PATH: "/usr/bin",
      CARGO_HOME: "/home/dev/.cargo",
      CARGO_BUILD_JOBS: "2",
      CARGO_HTTP_PROXY: "http://proxy.example:3128",
      INCLUDE: "C:\\sdk\\include",
      CARGO_TARGET_DIR: "/repo/packages/ellmgate-engine/target",
    })
    expect(injectedByCargo("CARGO_HOME")).toBe(false)
    expect(injectedByCargo("RUSTUP_TOOLCHAIN")).toBe(true)
  })

  it("copies a sidecar only when the build produced a newer one", () => {
    const scratch = createScratchDirSync("dev-sidecars")
    const dir = scratch.path
    try {
      const source = join(dir, "engine")
      const destination = join(dir, "placed")
      writeFileSync(source, "a")
      expect(isCurrent(source, destination)).toBe(false)
      writeFileSync(destination, "a")
      utimesSync(source, new Date(1_000_000), new Date(1_000_000))
      utimesSync(destination, new Date(2_000_000), new Date(2_000_000))
      expect(isCurrent(source, destination)).toBe(true)
      utimesSync(source, new Date(3_000_000), new Date(3_000_000))
      expect(isCurrent(source, destination)).toBe(false)
    } finally {
      removeScratchDirSync(scratch)
    }
  })
})

describe("one owner builds the dev sidecars", () => {
  it("routes the TUI, Desktop and VS Code dev flows through the shared builder", async () => {
    expect(await read("packages/ellmgate-tui/scripts/predev.ts")).toContain('from "../../../scripts/dev-sidecars"')
    expect(await read("packages/desktop/scripts/sidecar/builders.ts")).toContain(
      'from "../../../../scripts/dev-sidecars"',
    )
    expect(await read("sdks/vscode/script/bundle-engine.ts")).toContain('from "../../../scripts/dev-sidecars"')
  })

  it("keeps cargo out of the terminal client's build script", async () => {
    const buildScript = await read("packages/ellmgate-tui/crates/ellmgate-tui/build.rs")
    expect(buildScript).not.toContain("Command::new")
    expect(buildScript).not.toContain("ELLMGATE_SKIP_ENGINE_BUNDLE")
  })

  it("announces the long first build before it starts", async () => {
    const shared = await read("scripts/dev-sidecars.ts")
    expect(shared).toContain("the first build can take several minutes")
  })
})
