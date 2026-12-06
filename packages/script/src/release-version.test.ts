import { describe, expect, it } from "bun:test"
import type { ProductVersion } from "@vindcom/platform-core/version/product-version"
import {
  buildStamp,
  chooseReleaseVersion,
  devVersion,
  latestReleasedVersion,
  nextBetaVersion,
  releasedVersions,
  releaseLineOf,
} from "./release-version"

const at = new Date(Date.UTC(2026, 10, 4, 7, 5, 59))

function file(channel: ProductVersion.Channel, product = "0.1.0"): ProductVersion.File {
  return { product, channel, api: { version: 1, revision: 1 }, clientApi: { min: 1, max: 1 }, provisioningFormat: 2 }
}

describe("devVersion", () => {
  it("stamps the release line with the UTC minute", () => {
    expect(buildStamp(at)).toBe("202611040705")
    expect(devVersion("0.1.0", at)).toBe("0.1.0-dev.202611040705")
  })
})

describe("releasedVersions", () => {
  it("reads ellmgate-v tags only, never the inherited v tags or other streams", () => {
    expect(releasedVersions(["v1.2.5", "vscode-v0.0.13", "desktop-v1.0.0", "ellmgate-v0.1.0", "ellmgate-vx"])).toEqual([
      "0.1.0",
    ])
  })
})

describe("nextBetaVersion", () => {
  it("starts at beta.1 and counts up per release line", () => {
    expect(nextBetaVersion("0.2.0", [])).toBe("0.2.0-beta.1")
    expect(
      nextBetaVersion("0.2.0", ["ellmgate-v0.2.0-beta.1", "ellmgate-v0.2.0-beta.9", "ellmgate-v0.3.0-beta.40"]),
    ).toBe("0.2.0-beta.10")
  })
})

describe("latestReleasedVersion", () => {
  it("picks the highest by SemVer precedence", () => {
    expect(latestReleasedVersion([])).toBeUndefined()
    expect(latestReleasedVersion(["ellmgate-v0.1.0-beta.2", "ellmgate-v0.1.0", "ellmgate-v0.1.0-beta.10"])).toBe(
      "0.1.0",
    )
    expect(latestReleasedVersion(["ellmgate-v0.10.0", "ellmgate-v0.9.0", "v9.9.9"])).toBe("0.10.0")
  })
})

describe("releaseLineOf", () => {
  it("drops pre-release and build parts", () => {
    expect(releaseLineOf("1.2.3-beta.4+sha")).toBe("1.2.3")
  })
})

describe("chooseReleaseVersion", () => {
  it("derives the version from the channel in release/version.json", () => {
    expect(chooseReleaseVersion({ file: file("dev"), tags: [], at })).toBe("0.1.0-dev.202611040705")
    expect(chooseReleaseVersion({ file: file("beta"), tags: ["ellmgate-v0.1.0-beta.1"], at })).toBe("0.1.0-beta.2")
    expect(chooseReleaseVersion({ file: file("stable", "1.0.0"), tags: ["ellmgate-v0.1.0"], at })).toBe("1.0.0")
  })

  it("accepts an exact override on the same release line", () => {
    expect(chooseReleaseVersion({ file: file("dev"), override: " 0.1.0-rc.1 ", tags: [], at })).toBe("0.1.0-rc.1")
  })

  it("refuses overrides that are malformed, carry build metadata or leave the release line", () => {
    expect(() => chooseReleaseVersion({ file: file("dev"), override: '0.1.0", "x', tags: [], at })).toThrow("malformed")
    expect(() => chooseReleaseVersion({ file: file("dev"), override: "0.1.0+local", tags: [], at })).toThrow(
      "build metadata",
    )
    expect(() => chooseReleaseVersion({ file: file("dev"), override: "2.0.0", tags: [], at })).toThrow("release line")
  })

  it("refuses a version that is not greater than the latest ellmgate-v tag", () => {
    expect(() => chooseReleaseVersion({ file: file("stable"), tags: ["ellmgate-v0.1.0"], at })).toThrow("not greater")
    expect(() => chooseReleaseVersion({ file: file("dev"), tags: ["ellmgate-v0.1.0"], at })).toThrow("not greater")
    expect(chooseReleaseVersion({ file: file("stable"), tags: ["v1.2.5", "ellmgate-v0.1.0-beta.3"], at })).toBe("0.1.0")
  })
})
