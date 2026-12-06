import { describe, expect, it } from "bun:test"
import { readVersionFile } from "@ellmgate-ai/script"
import {
  ArtefactName,
  debVersion,
  macosBundleVersion,
  msiVersion,
  packageVersion,
  parseArchitecture,
  rpmVersion,
  splitVersion,
} from "./versions"

const FILE = {
  product: "0.1.0",
  channel: "dev",
  api: { version: 1, revision: 1 },
  clientApi: { min: 1, max: 1 },
  provisioningFormat: 2,
} as const

describe("packageVersion", () => {
  it("uses the stamped version when it is on the release line", () => {
    expect(packageVersion({ file: FILE, stamped: " 0.1.0-dev.202611170130 ", release: true })).toBe(
      "0.1.0-dev.202611170130",
    )
  })

  it("falls back to the local build of the release line, like the Rust version crate", () => {
    expect(packageVersion({ file: FILE, release: false })).toBe("0.1.0+local")
    expect(packageVersion({ file: FILE, stamped: "  ", release: false })).toBe("0.1.0+local")
  })

  it("refuses a release build without a stamped version", () => {
    expect(() => packageVersion({ file: FILE, release: true })).toThrow("ELLMGATE_RELEASE=1")
  })

  it("refuses malformed versions and versions on another line", () => {
    expect(() => packageVersion({ file: FILE, stamped: "v0.1.0", release: false })).toThrow("SemVer")
    expect(() => packageVersion({ file: FILE, stamped: "0.2.0", release: false })).toThrow("release line 0.1.0")
  })

  it("reads the repository version file", async () => {
    const file = await readVersionFile()
    expect(packageVersion({ file, release: false })).toBe(`${file.product}+local`)
  })
})

describe("splitVersion", () => {
  it("separates the core, pre-release and build parts", () => {
    expect(splitVersion("1.2.3-beta.4+local")).toEqual({ core: [1, 2, 3], pre: "beta.4", build: "local" })
    expect(splitVersion("1.2.3")).toEqual({ core: [1, 2, 3], pre: "", build: "" })
  })
})

describe("msiVersion", () => {
  it("keeps the three numeric fields Windows Installer compares", () => {
    expect(msiVersion("0.1.0-dev.202611170130")).toBe("0.1.0")
    expect(msiVersion("1.0.0")).toBe("1.0.0")
    expect(msiVersion("255.255.65535")).toBe("255.255.65535")
  })

  it("refuses fields Windows Installer cannot hold", () => {
    expect(() => msiVersion("256.0.0")).toThrow("field 1")
    expect(() => msiVersion("1.256.0")).toThrow("field 2")
    expect(() => msiVersion("1.0.65536")).toThrow("field 3")
  })
})

describe("debVersion", () => {
  it("sorts pre-releases before the release with a tilde", () => {
    expect(debVersion("0.1.0-dev.202611170130")).toBe("0.1.0~dev.202611170130-1")
    expect(debVersion("1.0.0")).toBe("1.0.0-1")
    expect(debVersion("0.1.0+local")).toBe("0.1.0+local-1")
  })
})

describe("rpmVersion", () => {
  it("sorts pre-releases before the release with a tilde and a fixed release", () => {
    expect(rpmVersion("0.1.0-beta.2")).toEqual({ version: "0.1.0~beta.2", release: "1" })
    expect(rpmVersion("1.0.0")).toEqual({ version: "1.0.0", release: "1" })
  })

  it("refuses identifiers rpm cannot carry", () => {
    expect(() => rpmVersion("1.0.0-rc-1")).toThrow("RPM")
    expect(() => rpmVersion("1.0.0+build-7")).toThrow("RPM")
  })
})

describe("artefact names", () => {
  it("names every artefact after the product version", () => {
    expect(ArtefactName.msi("0.1.0", "x64")).toBe("Ellmgate-0.1.0-windows-x64.msi")
    expect(ArtefactName.pkg("0.1.0")).toBe("Ellmgate-0.1.0-macos.pkg")
    expect(ArtefactName.deb("ellmgate", "0.1.0", "x64")).toBe("ellmgate_0.1.0_amd64.deb")
    expect(ArtefactName.rpm("ellmgate", "0.1.0", "x64")).toBe("ellmgate-0.1.0.x86_64.rpm")
    expect(ArtefactName.deb("ellmgate-desktop", "0.1.0", "arm64")).toBe("ellmgate-desktop_0.1.0_arm64.deb")
    expect(ArtefactName.rpm("ellmgate-desktop", "0.1.0", "arm64")).toBe("ellmgate-desktop-0.1.0.aarch64.rpm")
  })

  it("uses the numeric core for the macOS bundle version", () => {
    expect(macosBundleVersion("0.1.0-dev.1")).toBe("0.1.0")
  })

  it("accepts only the architectures that are built", () => {
    expect(parseArchitecture(undefined)).toBe("x64")
    expect(parseArchitecture("arm64")).toBe("arm64")
    expect(() => parseArchitecture("x86")).toThrow("x64 or arm64")
  })
})
