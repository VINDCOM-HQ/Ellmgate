import { describe, expect, it } from "bun:test"
import { deflateRawSync } from "node:zlib"
import { forbiddenEntry, releaseVersion, vsixFileName, vsixProblems, zipEntries, zipText } from "./vsix"

type FileSpec = { readonly name: string; readonly text: string; readonly deflate?: boolean }

function u16(value: number): Buffer {
  const buffer = Buffer.alloc(2)
  buffer.writeUInt16LE(value)
  return buffer
}

function u32(value: number): Buffer {
  const buffer = Buffer.alloc(4)
  buffer.writeUInt32LE(value)
  return buffer
}

function zip(files: readonly FileSpec[]): Buffer {
  const encoded = files.map((file) => {
    const raw = Buffer.from(file.text, "utf8")
    const data = file.deflate ? deflateRawSync(raw) : raw
    return { name: Buffer.from(file.name, "utf8"), data, raw, method: file.deflate ? 8 : 0 }
  })
  const locals = encoded.map((file) =>
    Buffer.concat([
      u32(0x04034b50),
      u16(20),
      u16(0),
      u16(file.method),
      u32(0),
      u32(0),
      u32(file.data.length),
      u32(file.raw.length),
      u16(file.name.length),
      u16(0),
      file.name,
      file.data,
    ]),
  )
  const offsets = locals.reduce<readonly number[]>(
    (all, _local, index) => [...all, index === 0 ? 0 : (all[index - 1] ?? 0) + (locals[index - 1]?.length ?? 0)],
    [],
  )
  const central = encoded.map((file, index) =>
    Buffer.concat([
      u32(0x02014b50),
      u16(20),
      u16(20),
      u16(0),
      u16(file.method),
      u32(0),
      u32(0),
      u32(file.data.length),
      u32(file.raw.length),
      u16(file.name.length),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(0),
      u32(offsets[index] ?? 0),
      file.name,
    ]),
  )
  const body = Buffer.concat(locals)
  const directory = Buffer.concat(central)
  const end = Buffer.concat([
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(files.length),
    u16(files.length),
    u32(directory.length),
    u32(body.length),
    u16(0),
  ])
  return Buffer.concat([body, directory, end])
}

const manifestXml = (version: string) =>
  `<?xml version="1.0"?><PackageManifest><Metadata><Identity Language="en-US" Id="ellmgate" Version="${version}" Publisher="vindcom" /></Metadata></PackageManifest>`

function vsix(version: string, extra: readonly FileSpec[] = []): Buffer {
  return zip([
    { name: "extension.vsixmanifest", text: manifestXml(version) },
    { name: "extension/package.json", text: JSON.stringify({ name: "ellmgate", version }), deflate: true },
    { name: "extension/dist/extension.js", text: "module.exports = {}", deflate: true },
    ...extra,
  ])
}

describe("releaseVersion", () => {
  it("uses the product version when no release version is stamped", () => {
    expect(releaseVersion({ product: "0.1.0", packageVersion: "0.1.0", stamped: undefined })).toBe("0.1.0")
    expect(releaseVersion({ product: "0.1.0", packageVersion: "0.1.0", stamped: " " })).toBe("0.1.0")
  })

  it("uses a stamped version once the manifest carries it", () => {
    const stamped = "0.1.0-dev.202611170130"
    expect(releaseVersion({ product: "0.1.0", packageVersion: stamped, stamped })).toBe(stamped)
  })

  it("refuses a manifest that was not stamped with the release version", () => {
    expect(() => releaseVersion({ product: "0.1.0", packageVersion: "0.1.0", stamped: "0.1.0-beta.1" })).toThrow(
      "stamp the manifests with script/publish.ts first",
    )
  })

  it("refuses versions that are malformed, carry build metadata or leave the release line", () => {
    expect(() => releaseVersion({ product: "0.1.0", packageVersion: "v0.1.0", stamped: "v0.1.0" })).toThrow(
      "is not a SemVer version",
    )
    expect(() => releaseVersion({ product: "0.1.0", packageVersion: "0.1.0+local", stamped: "0.1.0+local" })).toThrow(
      "must not carry build metadata",
    )
    expect(() => releaseVersion({ product: "0.1.0", packageVersion: "0.2.0", stamped: "0.2.0" })).toThrow(
      "is not on the release line 0.1.0",
    )
  })

  it("names the artefact after the version", () => {
    expect(vsixFileName("0.1.0")).toBe("ellmgate-0.1.0.vsix")
  })
})

describe("forbiddenEntry", () => {
  it("allows the extension's own files", () => {
    for (const name of ["extension/dist/extension.js", "extension/images/icon.png", "extension/licence.md"]) {
      expect(forbiddenEntry(name)).toBeUndefined()
    }
  })

  it("refuses binaries, the developer bin folder and the config schema", () => {
    for (const name of [
      "extension/bin/readme.txt",
      "extension/dist/ellmgate-engine",
      "extension/dist/ellmgate-tui.exe",
      "extension/dist/ELLMGATE-NETPROXY",
      "extension/node_modules/x/addon.node",
      "extension/dist/helper.dll",
      "extension/dist/lib.dylib",
      "extension/ellmgate-config.v2.schema.json",
    ]) {
      expect({ name, refused: forbiddenEntry(name) !== undefined }).toEqual({ name, refused: true })
    }
  })
})

describe("zip reading", () => {
  it("lists entries and reads stored and deflated text", () => {
    const archive = vsix("0.1.0")
    const entries = zipEntries(archive)
    expect(entries.map((entry) => entry.name)).toEqual([
      "extension.vsixmanifest",
      "extension/package.json",
      "extension/dist/extension.js",
    ])
    const packageEntry = entries[1]
    if (packageEntry === undefined) throw new Error("missing entry")
    expect(JSON.parse(zipText(archive, packageEntry))).toEqual({ name: "ellmgate", version: "0.1.0" })
  })

  it("refuses something that is not a zip", () => {
    expect(() => zipEntries(Buffer.alloc(64))).toThrow("not a zip archive")
  })
})

describe("vsixProblems", () => {
  it("accepts a VSIX at the expected version without binaries", () => {
    expect(vsixProblems(vsix("0.1.0"), "0.1.0")).toEqual([])
  })

  it("reports a version mismatch in both manifests", () => {
    expect(vsixProblems(vsix("0.0.9"), "0.1.0")).toEqual([
      "extension/package.json version is 0.0.9, expected 0.1.0",
      "extension.vsixmanifest version is 0.0.9, expected 0.1.0",
    ])
  })

  it("reports bundled binaries", () => {
    const problems = vsixProblems(vsix("0.1.0", [{ name: "extension/bin/ellmgate-engine", text: "ELF" }]), "0.1.0")
    expect(problems).toEqual(["extension/bin/ellmgate-engine: the bin folder is for development builds only"])
  })

  it("reports missing manifests", () => {
    const archive = zip([{ name: "extension/dist/extension.js", text: "" }])
    expect(vsixProblems(archive, "0.1.0")).toEqual([
      "extension/package.json version is undefined, expected 0.1.0",
      "extension.vsixmanifest version is undefined, expected 0.1.0",
    ])
  })
})
