import { describe, expect, it } from "bun:test"
import { type CargoMetadata, collectRust, shippedCrates } from "./cargo"

const REGISTRY = "registry+https://github.com/rust-lang/crates.io-index"

function pkg(name: string, options: { source?: string | null; kind?: string[]; license?: string | null } = {}) {
  return {
    id: `${name}-id`,
    name,
    version: "1.0.0",
    license: options.license === undefined ? "MIT" : options.license,
    license_file: null,
    manifest_path: `/registry/${name}/Cargo.toml`,
    source: options.source === undefined ? REGISTRY : options.source,
    repository: `https://github.com/example/${name}.git`,
    targets: [{ kind: options.kind ?? ["lib"] }],
  }
}

function dep(name: string, kinds: (string | null)[]) {
  return { pkg: `${name}-id`, dep_kinds: kinds.map((kind) => ({ kind })) }
}

const METADATA: CargoMetadata = {
  workspace_members: ["app-id", "local-id"],
  packages: [
    pkg("app", { source: null, kind: ["bin"] }),
    pkg("local", { source: null }),
    pkg("serde"),
    pkg("serde_derive", { kind: ["proc-macro"] }),
    pkg("syn"),
    pkg("tempfile"),
    pkg("cc"),
    pkg("both"),
  ],
  resolve: {
    nodes: [
      {
        id: "app-id",
        deps: [
          dep("local", [null]),
          dep("serde_derive", [null]),
          dep("tempfile", ["dev"]),
          dep("cc", ["build"]),
          dep("both", ["dev", null]),
        ],
      },
      { id: "local-id", deps: [dep("serde", [null])] },
      { id: "serde_derive-id", deps: [dep("syn", [null])] },
      { id: "serde-id", deps: [] },
      { id: "syn-id", deps: [] },
      { id: "tempfile-id", deps: [] },
      { id: "cc-id", deps: [] },
      { id: "both-id", deps: [] },
    ],
  },
}

describe("shippedCrates", () => {
  const found = shippedCrates(METADATA, "app")
  const listed = found.map((component) => component.name).sort()

  it("lists registry crates reached through normal dependencies, including through path crates", () => {
    expect(listed).toEqual(["both", "serde", "serde_derive"])
  })

  it("leaves out dev and build dependencies and what a proc macro uses at compile time", () => {
    expect(listed).not.toContain("tempfile")
    expect(listed).not.toContain("cc")
    expect(listed).not.toContain("syn")
  })

  it("records the licence and a clean repository link", () => {
    const serde = found.find((component) => component.name === "serde")
    expect(serde?.licence).toBe("MIT")
    expect(serde?.repository).toBe("https://github.com/example/serde")
  })

  it("rejects a root package that is not a workspace member", () => {
    expect(() => shippedCrates(METADATA, "serde")).toThrow("serde")
  })
})

describe("collectRust", () => {
  it("unions the crates of every target", async () => {
    const seen: string[] = []
    const components = await collectRust(
      { kind: "rust", manifest: "x/Cargo.toml", package: "app", targets: ["a", "b"] },
      async (_manifest, target) => {
        seen.push(target)
        return METADATA
      },
    )
    expect(seen.sort()).toEqual(["a", "b"])
    expect(components).toHaveLength(6)
  })
})
