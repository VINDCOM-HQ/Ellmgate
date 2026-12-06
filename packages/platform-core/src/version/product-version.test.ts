import { describe, expect, it } from "bun:test"
import { ProductVersion } from "./product-version"

const validFile = {
  product: "0.1.0",
  channel: "dev" as const,
  api: { version: 1, revision: 1 },
  clientApi: { min: 1, max: 1 },
  provisioningFormat: 2,
}

describe("ProductVersion.Version", () => {
  it("accepts release, pre-release and build versions", () => {
    for (const text of [
      "0.1.0",
      "1.0.0",
      "0.1.0-dev.202611150930",
      "1.0.0-beta.2",
      "0.1.0+local",
      "1.2.3-rc.1+sha.9",
    ]) {
      expect(ProductVersion.Version.safeParse(text).success).toBe(true)
    }
  })

  it("rejects anything outside SemVer 2.0.0", () => {
    for (const text of [
      "",
      "1",
      "1.2",
      "v1.2.3",
      "01.2.3",
      "1.2.3-",
      "1.2.3-01",
      "1.2.3+",
      "1.2.3-a..b",
      "1.2.3.4",
      '1.2.3"',
      " 1.2.3",
      "1".repeat(65),
    ]) {
      expect(ProductVersion.Version.safeParse(text).success).toBe(false)
    }
  })
})

describe("ProductVersion.File", () => {
  it("accepts the release file shape", () => {
    expect(ProductVersion.File.parse(validFile)).toEqual(validFile)
  })

  it("requires a plain release line, a known channel and an ordered client API range", () => {
    expect(ProductVersion.File.safeParse({ ...validFile, product: "0.1.0-dev.1" }).success).toBe(false)
    expect(ProductVersion.File.safeParse({ ...validFile, channel: "nightly" }).success).toBe(false)
    expect(ProductVersion.File.safeParse({ ...validFile, clientApi: { min: 2, max: 1 } }).success).toBe(false)
    expect(ProductVersion.File.safeParse({ ...validFile, provisioningFormat: 0 }).success).toBe(false)
    expect(ProductVersion.File.safeParse({ ...validFile, extra: true }).success).toBe(false)
  })
})

describe("ProductVersion.Manifests", () => {
  it("accepts unique repo-relative package.json paths", () => {
    const list = { manifests: [{ path: "packages/desktop/package.json", artefact: "Desktop" }] }
    expect(ProductVersion.Manifests.parse(list)).toEqual(list)
  })

  it("rejects duplicates, traversal and other files", () => {
    const entry = { path: "packages/desktop/package.json", artefact: "Desktop" }
    expect(ProductVersion.Manifests.safeParse({ manifests: [entry, entry] }).success).toBe(false)
    for (const path of ["../x/package.json", "/abs/package.json", "packages/desktop/Cargo.toml"]) {
      expect(ProductVersion.Manifests.safeParse({ manifests: [{ ...entry, path }] }).success).toBe(false)
    }
    expect(ProductVersion.Manifests.safeParse({ manifests: [] }).success).toBe(false)
  })
})

describe("ProductVersion.compare", () => {
  it("orders by SemVer precedence", () => {
    const ordered = [
      "0.1.0-alpha",
      "0.1.0-alpha.1",
      "0.1.0-alpha.beta",
      "0.1.0-beta",
      "0.1.0-beta.2",
      "0.1.0-beta.11",
      "0.1.0-dev.202611150930",
      "0.1.0",
      "0.1.1",
      "0.2.0",
      "1.0.0",
    ]
    ordered.slice(1).forEach((later, index) => {
      const earlier = ordered[index] ?? ""
      expect(ProductVersion.compare(earlier, later)).toBe(-1)
      expect(ProductVersion.compare(later, earlier)).toBe(1)
    })
  })

  it("ignores build metadata and rejects malformed input", () => {
    expect(ProductVersion.compare("0.1.0+local", "0.1.0")).toBe(0)
    expect(() => ProductVersion.compare("0.1.0", "nope")).toThrow()
  })
})

describe("ProductVersion tags", () => {
  it("prefixes and strips ellmgate-v only", () => {
    expect(ProductVersion.tag("0.1.0")).toBe("ellmgate-v0.1.0")
    expect(ProductVersion.versionFromTag("ellmgate-v1.0.0-beta.1")).toBe("1.0.0-beta.1")
    expect(ProductVersion.versionFromTag("v1.2.5")).toBeUndefined()
    expect(ProductVersion.versionFromTag("vscode-v0.0.13")).toBeUndefined()
    expect(ProductVersion.versionFromTag("ellmgate-vnext")).toBeUndefined()
    expect(() => ProductVersion.tag("1.2")).toThrow()
  })
})
