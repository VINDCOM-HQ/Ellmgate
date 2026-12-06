import { describe, expect, it } from "bun:test"
import path from "node:path"
import {
  cargoProblems,
  collectInputs,
  DESKTOP_TAURI_VERSION,
  lockProblems,
  packageProblems,
  readTexts,
  rustProblems,
  SKIPPED_DIRS,
  versionProblems,
  workspaceLockEntries,
  type VersionInputs,
} from "./check-versions.ts"

const released = new Set(["packages/desktop/package.json", "sdks/vscode/package.json"])

function inputs(overrides: Partial<VersionInputs>): VersionInputs {
  return {
    product: "0.1.0",
    released,
    packages: [
      { path: "packages/desktop/package.json", version: "0.1.0", private: true },
      { path: "sdks/vscode/package.json", version: "0.1.0", private: undefined },
      { path: "packages/util/package.json", version: "0.0.0", private: true },
    ],
    missingReleased: [],
    lock: [],
    cargo: [],
    rust: [],
    tauriVersion: DESKTOP_TAURI_VERSION,
    ...overrides,
  }
}

describe("packageProblems", () => {
  it("expects the product version on released manifests and 0.0.0 elsewhere", () => {
    expect(
      packageProblems("0.1.0", released, { path: "packages/desktop/package.json", version: "0.1.0", private: true }),
    ).toEqual([])
    expect(
      packageProblems("0.1.0", released, { path: "packages/desktop/package.json", version: "1.1.53", private: true }),
    ).toEqual(['packages/desktop/package.json: version is "1.1.53", expected "0.1.0"'])
    expect(
      packageProblems("0.1.0", released, { path: "packages/util/package.json", version: "0.1.0", private: true }),
    ).toEqual(['packages/util/package.json: version is "0.1.0", expected "0.0.0"'])
  })

  it("requires a version field and private on packages that are not released", () => {
    expect(
      packageProblems("0.1.0", released, { path: "packages/x/package.json", version: undefined, private: undefined }),
    ).toEqual([
      'packages/x/package.json: version is undefined, expected "0.0.0"',
      "packages/x/package.json: a package that is not released must be private",
    ])
  })
})

describe("workspaceLockEntries and lockProblems", () => {
  const lock = [
    '  "workspaces": {',
    '    "": {',
    '      "name": "ellmgate",',
    "    },",
    '    "packages/util": {',
    '      "name": "@ellmgate-ai/util",',
    '      "version": "0.1.0",',
    "    },",
    '    "packages/script": {',
    '      "name": "@ellmgate-ai/script",',
    '      "dependencies": {},',
    "    },",
  ].join("\n")

  it("reads workspace versions from bun.lock", () => {
    expect(workspaceLockEntries(lock)).toEqual([
      { path: "packages/util", version: "0.1.0" },
      { path: "packages/script", version: undefined },
    ])
  })

  it("flags a lockfile that disagrees with the manifests", () => {
    const packages = [
      { path: "packages/util/package.json", version: "0.0.0", private: true },
      { path: "packages/script/package.json", version: "0.0.0", private: true },
    ]
    expect(lockProblems(packages, workspaceLockEntries(lock))).toEqual([
      "bun.lock: workspace packages/util records 0.1.0; run bun install",
      "bun.lock: workspace packages/script records no version; run bun install",
    ])
  })
})

describe("cargoProblems", () => {
  it("accepts 0.0.0 crates that are not published, and workspace inheritance", () => {
    expect(
      cargoProblems({ path: "a/Cargo.toml", text: '[package]\nname = "a"\nversion = "0.0.0"\npublish = false\n' }),
    ).toEqual([])
    expect(
      cargoProblems({
        path: "b/Cargo.toml",
        text: '[package]\nname = "b"\nversion.workspace = true\npublish.workspace = true\n[dependencies]\nx = { version = "1.2.3" }\n',
      }),
    ).toEqual([])
    expect(
      cargoProblems({
        path: "c/Cargo.toml",
        text: '[workspace]\nmembers = []\n[workspace.package]\nversion = "0.0.0"\npublish = false\n',
      }),
    ).toEqual([])
  })

  it("flags a non-zero version or a publishable crate", () => {
    expect(cargoProblems({ path: "d/Cargo.toml", text: '[package]\nname = "d"\nversion = "0.1.0"\n' })).toEqual([
      'd/Cargo.toml: [package] version is "0.1.0", expected "0.0.0"',
      "d/Cargo.toml: [package] must set publish = false",
    ])
    expect(
      cargoProblems({ path: "e/Cargo.toml", text: '[workspace.package]\nversion = "1.1.53"\npublish = false\n' }),
    ).toEqual(['e/Cargo.toml: [workspace.package] version is "1.1.53", expected "0.0.0"'])
  })
})

describe("rustProblems", () => {
  it("flags compile-time version reads outside the product version crate", () => {
    expect(rustProblems({ path: "packages/x/src/lib.rs", text: 'let v = env!("CARGO_PKG_VERSION");' })).toHaveLength(1)
    expect(rustProblems({ path: "packages/x/src/lib.rs", text: 'option_env!("ELLMGATE_VERSION")' })).toHaveLength(1)
    expect(rustProblems({ path: "packages/x/src/lib.rs", text: "ellmgate_product_version::current()" })).toEqual([])
    expect(
      rustProblems({ path: "packages/product-version-rs/tests/version.rs", text: 'option_env!("ELLMGATE_VERSION")' }),
    ).toEqual([])
  })
})

describe("versionProblems", () => {
  it("is empty for a consistent tree", () => {
    expect(versionProblems(inputs({}))).toEqual([])
  })

  it("reports missing released manifests, retired versions and a detached Desktop version", () => {
    const problems = versionProblems(
      inputs({
        missingReleased: ["packages/gone/package.json"],
        packages: [{ path: "packages/util/package.json", version: "1.1.53", private: true }],
        tauriVersion: "1.1.53",
      }),
    )
    expect(problems).toContain("release/manifests.json lists packages/gone/package.json, which does not exist")
    expect(problems).toContain("packages/util/package.json: carries the retired version 1.1.53")
    expect(problems.some((line) => line.includes("tauri.conf.json"))).toBe(true)
  })
})

describe("file reading", () => {
  it("skips local tool folders such as agent worktrees", () => {
    expect(SKIPPED_DIRS.has(".claude")).toBe(true)
  })

  it("reads more files than one batch in their listed order", async () => {
    const files = Array.from({ length: 150 }, () => "script/check-versions.ts")
    const texts = await readTexts(path.join(import.meta.dir, ".."), files)
    expect(texts.map((entry) => entry.path)).toEqual(files)
    expect(new Set(texts.map((entry) => entry.text.length)).size).toBe(1)
  })
})

describe("the repository", () => {
  it("passes check-versions", async () => {
    expect(versionProblems(await collectInputs())).toEqual([])
  })
})
