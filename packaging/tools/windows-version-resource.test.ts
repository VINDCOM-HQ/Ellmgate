import { describe, expect, it } from "bun:test"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { REPO_ROOT } from "@ellmgate-ai/script"
import { createScratchDirSync, removeScratchDirSync } from "../../packages/platform-core/src/testing/scratch-dir"
import { MSI_SIDECARS } from "./build-msi"
import {
  COMMUNITY_RESOURCE_BINARIES,
  RESOURCE_HELPER_DIR,
  type ResourceBinary,
  embedCall,
  resourceWiringProblems,
} from "./windows-version-resource"

const read = (relative: string) => readFileSync(path.join(REPO_ROOT, relative), "utf8")

describe("Windows version resources", () => {
  it("name only Windows sidecars the MSI ships", () => {
    for (const binary of COMMUNITY_RESOURCE_BINARIES) expect(MSI_SIDECARS).toContain(binary.shippedName)
  })

  it("are embedded by each Community binary's build script through the one shared helper", () => {
    for (const binary of COMMUNITY_RESOURCE_BINARIES) expect(resourceWiringProblems(binary)).toEqual([])
  })

  it("report a build script that skips the helper or a manifest that does not take it as a build dependency", () => {
    const scratch = createScratchDirSync("ellmgate-windows-version-resource-")
    const root = scratch.path
    try {
      const binary: ResourceBinary = {
        crateDir: "crate",
        binTarget: "ellmgate-tui",
        shippedName: "ellmgate-tui",
        description: "Ellmgate terminal client",
      }
      mkdirSync(path.join(root, "crate"), { recursive: true })
      writeFileSync(path.join(root, "crate/Cargo.toml"), '[[bin]]\nname = "ellmgate-tui"\n')
      writeFileSync(path.join(root, "crate/build.rs"), 'fn main() { embed_resource::compile("x.rc") }\n')
      expect(resourceWiringProblems(binary, root)).toEqual([
        "crate/build.rs does not embed ellmgate-tui details",
        `crate/build.rs compiles a resource itself instead of through ${RESOURCE_HELPER_DIR}`,
        `crate/Cargo.toml does not take ${RESOURCE_HELPER_DIR} as a build dependency`,
      ])
      writeFileSync(
        path.join(root, "crate/Cargo.toml"),
        '[[bin]]\nname = "ellmgate-tui"\n\n[build-dependencies]\nellmgate-windows-resource = { path = "../packages/windows-resource-rs" }\n',
      )
      writeFileSync(
        path.join(root, "crate/build.rs"),
        `fn main() -> Result<(), String> {\n    ${embedCall(binary)}\n}\n`,
      )
      expect(resourceWiringProblems(binary, root)).toEqual([])
    } finally {
      removeScratchDirSync(scratch)
    }
  })

  it("pin the resource compiler crate exactly and only for Windows hosts", () => {
    const manifest = read(path.join(RESOURCE_HELPER_DIR, "Cargo.toml"))
    expect(manifest).toContain("[target.'cfg(windows)'.dependencies]\nembed-resource = \"=3.0.6\"")
    expect(manifest.split("embed-resource").length).toBe(2)
    const lib = read(path.join(RESOURCE_HELPER_DIR, "src/lib.rs"))
    expect(lib).toContain('std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows")')
    expect(lib).toContain("embed_resource::compile_for(script, [bin_target], embed_resource::NONE)")
    expect(lib).toContain("Err(reason) if release_requested() => Err(reason)")
  })
})
