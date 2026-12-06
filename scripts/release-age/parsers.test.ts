import { describe, expect, it } from "bun:test"
import {
  type Entry,
  newEntries,
  parseActionUses,
  parseBunLock,
  parseCargoLock,
  parseImageRefs,
  parsePackageLock,
  parseProviderLock,
  parseToolsLock,
} from "./entries.ts"
import { parsePackageManager, parseRustToolchain, parsersFor, parseWorkflowPins } from "./pins.ts"

const DIGEST = `sha256:${"a".repeat(64)}`
const SHA = "3d3c42e5aac5ba805825da76410c181273ba90b1"

function short(entries: Entry[]): string[] {
  return entries.map((item) => `${item.kind} ${item.name}@${item.version}`)
}

describe("bun.lock", () => {
  it("reads registry packages and npm tarball URLs, skips local packages and flags other sources", () => {
    const text = [
      '  "packages": {',
      '    "@ai-sdk/provider": ["@ai-sdk/provider@2.0.5", "", { "dependencies": {} }, "sha512-x"],',
      '    "@example/local": ["@example/local@workspace:packages/local"],',
      '    "left-pad": ["left-pad@https://registry.npmjs.org/left-pad/-/left-pad-9.9.9.tgz", {}],',
      '    "forked": ["forked@github:example/forked#abc", {}, "abc"],',
      '    "private": ["private@1.0.0", "https://npm.example.test/", {}, "sha512-z"],',
    ].join("\n")
    expect(short(parseBunLock("bun.lock", text))).toEqual([
      "npm @ai-sdk/provider@2.0.5",
      "npm left-pad@9.9.9",
      "unverified forked@github:example/forked#abc",
      "unverified private@1.0.0 from https://npm.example.test/",
    ])
  })
})

describe("package-lock.json", () => {
  it("reads registry packages, skips links and flags other sources", () => {
    const text = JSON.stringify({
      packages: {
        "": { name: "site" },
        "node_modules/next": { version: "16.4.6", resolved: "https://registry.npmjs.org/next/-/next-16.4.6.tgz" },
        "node_modules/a/node_modules/@scope/b": {
          version: "1.2.3",
          resolved: "https://registry.npmjs.org/@scope/b/-/b-1.2.3.tgz",
        },
        "node_modules/local": { resolved: "packages/local", link: true },
        "node_modules/git": { version: "1.0.0", resolved: "git+ssh://git@github.com/example/git.git#abc" },
      },
    })
    expect(short(parsePackageLock("package-lock.json", text))).toEqual([
      "npm next@16.4.6",
      "npm @scope/b@1.2.3",
      "unverified git@git+ssh://git@github.com/example/git.git#abc",
    ])
  })
})

describe("Cargo.lock", () => {
  it("reads crates.io packages, skips path packages and flags git sources", () => {
    const text = [
      "[[package]]",
      'name = "tokio"',
      'version = "1.54.1"',
      'source = "registry+https://github.com/rust-lang/crates.io-index"',
      "",
      "[[package]]",
      'name = "ellmgate-engine"',
      'version = "0.0.0"',
      "dependencies = [",
      "]",
      "",
      "[[package]]",
      'name = "forked"',
      'version = "0.1.0"',
      'source = "git+https://github.com/example/forked#abc"',
    ].join("\r\n")
    expect(short(parseCargoLock("Cargo.lock", text))).toEqual([
      "crate tokio@1.54.1",
      "unverified forked@0.1.0 from git+https://github.com/example/forked#abc",
    ])
  })
})

describe("workflows and images", () => {
  it("reads pinned actions with their version comment", () => {
    const text = `      - uses: actions/checkout@${SHA} # v7.0.1\n      - uses: github/codeql-action/init@${SHA}\n      - uses: ./.github/actions/setup-bun\n`
    expect(parseActionUses("ci.yml", text)).toEqual([
      { kind: "action", name: "actions/checkout", version: SHA, file: "ci.yml", hint: "v7.0.1" },
      { kind: "action", name: "github/codeql-action", version: SHA, file: "ci.yml" },
    ])
  })

  it("reads digest-pinned images, including bare official images and docker:// actions", () => {
    const text = [
      `FROM oven/bun:1.4.3-alpine@${DIGEST} AS build`,
      `FROM node@${DIGEST}`,
      `    image: postgres:17.6@${DIGEST}`,
      `  TRUFFLEHOG_IMAGE: ghcr.io/trufflesecurity/trufflehog:3.99.4@${DIGEST}`,
      `      - uses: docker://alpine:3.20@${DIGEST}`,
    ].join("\n")
    expect(parseImageRefs("Dockerfile", text).map((item) => `${item.name}:${item.hint ?? ""}`)).toEqual([
      "oven/bun:1.4.3-alpine",
      "node:",
      "postgres:17.6",
      "ghcr.io/trufflesecurity/trufflehog:3.99.4",
      "alpine:3.20",
    ])
  })

  it("reads version pins and Rust toolchains in workflows and flags unknown version pins", () => {
    const text = [
      "env:",
      "  GITLEAKS_VERSION: 8.30.1",
      '  CARGO_CYCLONEDX_VERSION: "0.5.7"',
      "  MYSTERY_VERSION: 1.2.3",
      "  MDM_VERSION: ${{ needs.version.outputs.version }}",
      "      - uses: dtolnay/rust-toolchain@x",
      "        with:",
      '          toolchain: "1.93"',
    ].join("\n")
    expect(short(parseWorkflowPins("ci.yml", text))).toEqual([
      "tool gitleaks/gitleaks@8.30.1",
      "crate cargo-cyclonedx@0.5.7",
      "unverified MYSTERY_VERSION@1.2.3",
      "tool rust-lang/rust@1.93.0",
    ])
  })

  it("reads the Rust toolchain file and the Bun package manager", () => {
    expect(short(parseRustToolchain("rust-toolchain.toml", '[toolchain]\nchannel = "1.93"\n'))).toEqual([
      "tool rust-lang/rust@1.93.0",
    ])
    expect(parseRustToolchain("rust-toolchain.toml", '[toolchain]\nchannel = "stable"\n')).toEqual([])
    expect(parsePackageManager("package.json", JSON.stringify({ packageManager: "bun@1.4.3" }))).toEqual([
      { kind: "tool", name: "oven-sh/bun", version: "1.4.3", hint: "bun", file: "package.json" },
    ])
  })
})

describe("lock files and providers", () => {
  it("reads tools.lock.json and the OpenTofu provider lock", () => {
    const tools = JSON.stringify({
      tools: { gitleaks: { version: "8.30.1", repository: "https://github.com/gitleaks/gitleaks" } },
    })
    expect(parseToolsLock("tools.lock.json", tools)).toEqual([
      { kind: "tool", name: "gitleaks/gitleaks", version: "8.30.1", file: "tools.lock.json", hint: "gitleaks" },
    ])
    const hcl =
      'provider "registry.opentofu.org/hashicorp/azurerm" {\n  version     = "5.11.0"\n  constraints = "5.11.0"\n}\n'
    expect(short(parseProviderLock(".terraform.lock.hcl", hcl))).toEqual([
      "provider registry.opentofu.org/hashicorp/azurerm@5.11.0",
    ])
  })
})

describe("file routing", () => {
  it("routes each file type to its parsers and skips tests", () => {
    expect(parsersFor("bun.lock")).toEqual([parseBunLock])
    expect(parsersFor("packages/gateway/Cargo.lock")).toEqual([parseCargoLock])
    expect(parsersFor(".github/workflows/ci.yml")).toEqual([parseActionUses, parseImageRefs, parseWorkflowPins])
    expect(parsersFor("deploy/Dockerfile.gateway")).toEqual([parseImageRefs])
    expect(parsersFor("deploy/gateway.Dockerfile")).toEqual([parseImageRefs])
    expect(parsersFor("deploy/Containerfile")).toEqual([parseImageRefs])
    expect(parsersFor("deploy/Dockerfile.dockerignore")).toEqual([])
    expect(parsersFor("packages/rust-toolchain.toml")).toEqual([parseRustToolchain])
    expect(parsersFor("package.json")).toEqual([parsePackageManager])
    expect(parsersFor("packages/lane/src/machine-lane.ts")).toEqual([parseImageRefs])
    expect(parsersFor("packages/lane/src/machine-lane.test.ts")).toEqual([])
    expect(parsersFor("packages/lane/test/support.ts")).toEqual([])
    expect(parsersFor("README.md")).toEqual([])
  })
})

describe("new entries", () => {
  it("keeps only versions the base did not already pin, once each", () => {
    const base: Entry[] = [{ kind: "npm", name: "zod", version: "4.6.7", file: "bun.lock" }]
    const head: Entry[] = [
      ...base,
      { kind: "npm", name: "zod", version: "4.6.8", file: "bun.lock" },
      { kind: "npm", name: "zod", version: "4.6.8", file: "other/bun.lock" },
    ]
    expect(short(newEntries(head, base))).toEqual(["npm zod@4.6.8"])
  })
})
