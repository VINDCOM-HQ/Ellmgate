import { describe, expect, it } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { createScratchDirSync, removeScratchDirSync } from "../../packages/platform-core/src/testing/scratch-dir"
import { loadEditions, parseEditions } from "./editions"
import { COMMUNITY_SCAN_ALLOWLIST, buildPatterns, scanTree, withoutEmbeddedData } from "./static-scan"

const REPO_ROOT = join(import.meta.dir, "..", "..")

const editions = parseEditions({
  enterpriseRoot: "ee",
  communityExport: { excludePaths: ["ee", "internal-notes", ".github/workflows/publish.yml"] },
  enterprise: [{ id: "example-feature", path: "ee/example-feature", npm: "@vindcom/example-feature", crate: null }],
})

const rootFileEditions = parseEditions({
  enterpriseRoot: "ee",
  communityExport: {
    excludePaths: ["ee", "TEAM-GUIDE.md", "packages/web/TEAM-GUIDE.md"],
    unscannedPaths: ["TEAM-GUIDE.md"],
  },
  enterprise: [],
})

function scanFixture(
  files: Record<string, string | Buffer>,
  allowlist = COMMUNITY_SCAN_ALLOWLIST,
  scanEditions = editions,
) {
  const scratch = createScratchDirSync("static-scan")
  try {
    for (const [file, content] of Object.entries(files)) {
      const path = join(scratch.path, file)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, content)
    }
    return scanTree(scratch.path, Object.keys(files), scanEditions, allowlist)
  } finally {
    removeScratchDirSync(scratch)
  }
}

describe("static scan of every exported text file", () => {
  it("fails a Markdown file that names an Enterprise npm package", () => {
    const findings = scanFixture({ "docs/new-page.md": "Install `@vindcom/example-feature` to enable the wiki.\n" })
    expect(findings.map((finding) => [finding.file, finding.kind])).toEqual([["docs/new-page.md", "npm"]])
  })

  it("passes an allowlisted doc line and still fails the same text elsewhere", () => {
    const allowlist = [{ file: "docs/edition.md", contains: "`@vindcom/example-feature`", reason: "fixture" }]
    const text = "The wiki ships in `@vindcom/example-feature`.\n"
    expect(scanFixture({ "docs/edition.md": text }, allowlist)).toEqual([])
    expect(scanFixture({ "docs/other.md": text }, allowlist)).toHaveLength(1)
  })

  it("scans SQL, CSS, HTML and extension-less dotfiles for Enterprise paths", () => {
    const findings = scanFixture(
      {
        "packages/a/migrations/0001.sql": "-- see ee/example-feature/migrations\n",
        "packages/a/src/app.css": "@import '../../ee/example-feature/theme.css';\n",
        "packages/a/index.html": '<script src="/ee/example-feature/x.js"></script>\n',
        ".dockerignore": "ee/example-feature/test\n",
        "docs/release.md": "Notes live in internal-notes/plans.\n",
        "docs/ci.md": "See .github/workflows/publish.yml for releases\n",
      },
      [],
    )
    expect(findings.map((finding) => finding.file).sort()).toEqual([
      ".dockerignore",
      "docs/ci.md",
      "docs/release.md",
      "packages/a/index.html",
      "packages/a/migrations/0001.sql",
      "packages/a/src/app.css",
    ])
  })

  it("fails a source file that contains a NUL byte instead of skipping it as binary", () => {
    const findings = scanFixture({ "packages/a/src/hidden.ts": Buffer.from("const a = 1\nconst b = '\u0000'\n") })
    expect(findings.map((finding) => [finding.kind, finding.line])).toEqual([["nul", 2]])
  })

  it("does not let an allowlist entry excuse a NUL byte", () => {
    const allowlist = [{ file: "packages/a/src/hidden.ts", reason: "fixture" }]
    const findings = scanFixture({ "packages/a/src/hidden.ts": Buffer.from("x\u0000y") }, allowlist)
    expect(findings.map((finding) => finding.kind)).toEqual(["nul"])
  })

  it("skips real binaries and unknown files that carry NUL bytes", () => {
    const findings = scanFixture({
      "assets/logo.png": Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x65, 0x65, 0x2f]),
      "packages/a/data/blob.dat": Buffer.from("ee/example-feature\u0000"),
    })
    expect(findings).toEqual([])
  })

  it("ignores base64 payloads inside data URIs but not text around them", () => {
    expect(withoutEmbeddedData('href="data:image/png;base64,AAee/BB+ee/Cg==" x')).toBe('href="data:" x')
    const findings = scanFixture({
      "packages/a/logo.svg":
        '<image href="data:image/png;base64,QUJDee/examplefeatureXYZ=="/>\n<!-- ee/example-feature -->\n',
    })
    expect(findings.map((finding) => finding.line)).toEqual([2])
  })

  it("does not scan for mentions of an excluded path listed as unscanned", () => {
    const findings = scanFixture(
      {
        "packages/a/plain.md": "Agents read TEAM-GUIDE.md in every project.\n",
        "packages/a/code.ts": 'const guide = join(root, "TEAM-GUIDE.md")\n',
      },
      COMMUNITY_SCAN_ALLOWLIST,
      rootFileEditions,
    )
    expect(findings).toEqual([])
  })

  it("still flags an excluded nested file by its full path", () => {
    const findings = scanFixture(
      { "packages/a/nested.md": "Read packages/web/TEAM-GUIDE.md first.\n" },
      COMMUNITY_SCAN_ALLOWLIST,
      rootFileEditions,
    )
    expect(findings.map((finding) => finding.file)).toEqual(["packages/a/nested.md"])
  })

  it("refuses an unscanned path that is not excluded", () => {
    expect(() =>
      parseEditions({
        enterpriseRoot: "ee",
        communityExport: { excludePaths: ["ee"], unscannedPaths: ["TEAM-GUIDE.md"] },
        enterprise: [],
      }),
    ).toThrow("must also be in excludePaths")
  })

  it("keeps buildPatterns covering npm names, excluded paths, crates and private repositories", () => {
    expect(buildPatterns(editions).map((pattern) => pattern.kind)).toEqual([
      "npm",
      "path",
      "path",
      "path",
      "private",
      "private",
    ])
  })
})

describe("private repository references", () => {
  function privateMatches(text: string): string[] {
    return scanFixture({ "docs/page.md": text })
      .filter((finding) => finding.kind === "private")
      .map((finding) => finding.match)
  }

  it("fails any image repository that is not a public -community one", () => {
    expect(privateMatches("image: ${IMAGE:-vindcomofficial/ellmgate-admin-console}:${TAG}")).toEqual([
      "vindcomofficial/ellmgate-admin-console",
    ])
    expect(privateMatches("docker.io/vindcomofficial/ellmgate-gateway@sha256:abc")).toEqual([
      "vindcomofficial/ellmgate-gateway",
    ])
    expect(privateMatches("pull VINDCOMOFFICIAL/ellmgate-webui-enterprise:1.0.0")).toEqual([
      "VINDCOMOFFICIAL/ellmgate-webui-enterprise",
    ])
    expect(privateMatches("remove each vindcomofficial/ellmgate-* image")).toEqual(["vindcomofficial/ellmgate-*"])
    expect(privateMatches("vindcomofficial/ellmgate-community-tools")).toEqual([
      "vindcomofficial/ellmgate-community-tools",
    ])
  })

  it("passes the public -community image repositories in every written form", () => {
    expect(privateMatches("image: ${IMAGE:-vindcomofficial/ellmgate-admin-console-community}:${TAG}")).toEqual([])
    expect(privateMatches("oci://docker.io/vindcomofficial/ellmgate-<name>-community@sha256:<digest>")).toEqual([])
    expect(privateMatches("https://hub.docker.com/r/vindcomofficial/ellmgate-webui-community)")).toEqual([])
    expect(privateMatches("each vindcomofficial/ellmgate-*-community image")).toEqual([])
  })

  it("fails any GitHub repository of the organisation except the public one", () => {
    expect(privateMatches("https://github.com/VINDCOM-HQ/ellmgate-internal.git")).toEqual([
      "VINDCOM-HQ/ellmgate-internal.git",
    ])
    expect(privateMatches("gh secret set X --repo vindcom-hq/ellmgate-activation")).toEqual([
      "vindcom-hq/ellmgate-activation",
    ])
    expect(privateMatches("see VINDCOM-HQ/ellmgate.wiki for notes")).toEqual(["VINDCOM-HQ/ellmgate.wiki"])
  })

  it("passes the public repository and team handles", () => {
    expect(privateMatches("git clone https://github.com/VINDCOM-HQ/ellmgate.git")).toEqual([])
    expect(privateMatches("if: github.repository == 'VINDCOM-HQ/ellmgate'")).toEqual([])
    expect(privateMatches("the source is at VINDCOM-HQ/ellmgate.")).toEqual([])
    expect(privateMatches('"owner": "@VINDCOM-HQ/vindcom_eng"')).toEqual([])
  })
})

describe("scan allowlist hygiene", () => {
  it("gives every allowlist entry a reason and lists each file and text pair once", () => {
    expect(COMMUNITY_SCAN_ALLOWLIST.filter((entry) => entry.reason.trim().length === 0)).toEqual([])
    const keys = COMMUNITY_SCAN_ALLOWLIST.map((entry) => `${entry.file}\u0001${entry.contains ?? ""}`)
    expect(keys.length).toBe(new Set(keys).size)
  })

  it("never allowlists an excluded path", () => {
    const real = loadEditions(REPO_ROOT)
    const excluded = COMMUNITY_SCAN_ALLOWLIST.filter((entry) =>
      real.excludePaths.some((path) => entry.file === path || entry.file.startsWith(`${path}/`)),
    )
    expect(excluded).toEqual([])
  })
})
