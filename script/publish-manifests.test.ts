import { describe, expect, it } from "bun:test"
import {
  assertReleaseVersion,
  isReleasedManifest,
  releasedManifestPaths,
  rewriteLockfileWorkspaceVersions,
  rewriteManifestVersion,
  toRepoPath,
} from "./publish-manifests.ts"

const released = releasedManifestPaths({
  manifests: [
    { path: "packages/desktop/package.json", artefact: "Desktop" },
    { path: "sdks/vscode/package.json", artefact: "VS Code" },
  ],
})

describe("isReleasedManifest", () => {
  it("keeps only the manifests listed in release/manifests.json", () => {
    expect(isReleasedManifest("packages/desktop/package.json", released)).toBe(true)
    expect(isReleasedManifest("sdks/vscode/package.json", released)).toBe(true)
  })

  it("never rewrites unlisted, root, dependency or build output manifests", () => {
    expect(isReleasedManifest("package.json", released)).toBe(false)
    expect(isReleasedManifest("packages/util/package.json", released)).toBe(false)
    expect(isReleasedManifest("packages/desktop/node_modules/x/package.json", released)).toBe(false)
    expect(isReleasedManifest("packages/desktop/dist/package.json", released)).toBe(false)
  })
})

describe("toRepoPath", () => {
  it("strips the repository root on both separators", () => {
    expect(toRepoPath("C:\\repo\\packages\\desktop\\package.json", "C:\\repo")).toBe("packages/desktop/package.json")
    expect(toRepoPath("/repo/packages/desktop/package.json", "/repo/")).toBe("packages/desktop/package.json")
  })
})

describe("assertReleaseVersion", () => {
  it("accepts release and preview versions", () => {
    expect(assertReleaseVersion("1.2.3")).toBe("1.2.3")
    expect(assertReleaseVersion("0.1.0-dev.202611130000")).toBe("0.1.0-dev.202611130000")
  })

  it("rejects anything that could break out of a JSON string or is not SemVer", () => {
    expect(() => assertReleaseVersion('1.2.3", "x": "y')).toThrow("malformed")
    expect(() => assertReleaseVersion("")).toThrow("malformed")
    expect(() => assertReleaseVersion("1.2")).toThrow("malformed")
  })
})

describe("rewriteManifestVersion", () => {
  it("replaces only the top-level version field", () => {
    const text = '{\n  "name": "a",\n  "version": "0.1.0",\n  "engines": {\n    "version": "keep"\n  }\n}'
    expect(rewriteManifestVersion(text, "1.0.0")).toBe(
      '{\n  "name": "a",\n  "version": "1.0.0",\n  "engines": {\n    "version": "keep"\n  }\n}',
    )
  })
})

describe("rewriteLockfileWorkspaceVersions", () => {
  const lock = [
    "{",
    '  "workspaces": {',
    '    "": {',
    '      "name": "ellmgate",',
    '      "dependencies": {},',
    "    },",
    '    "packages/util": {',
    '      "name": "@ellmgate-ai/util",',
    '      "version": "0.0.0",',
    "    },",
    '    "packages/desktop": {',
    '      "name": "@ellmgate-ai/desktop",',
    '      "version": "0.1.0",',
    "    },",
    "  },",
    '  "packages": {',
    '    "zod": ["zod@4.1.0", "", {}, "sha512-x"],',
    "  },",
    "}",
  ].join("\n")

  it("stamps listed workspaces and leaves the rest and the packages alone", () => {
    const next = rewriteLockfileWorkspaceVersions(lock, "0.2.0", released)
    expect(next).toContain('"name": "@ellmgate-ai/desktop",\n      "version": "0.2.0"')
    expect(next).toContain('"name": "@ellmgate-ai/util",\n      "version": "0.0.0"')
    expect(next).toContain('"zod": ["zod@4.1.0"')
  })
})
