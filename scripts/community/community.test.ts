import { describe, expect, it } from "bun:test"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { createScratchDirSync, removeScratchDirSync } from "../../packages/platform-core/src/testing/scratch-dir"
import { enterpriseNpmNames, isExcluded, parseEditions, type Editions } from "./editions"
import { diffLockfiles, enterpriseLockEntries, parseBunLock, stripTrailingCommas, type BunLock } from "./lockfile"
import {
  agentConfigSectionKeys,
  EDITION_REQUIREMENT,
  LICENSE_REQUIRED,
  enterpriseMarkersIn,
  isUsableBinary,
  probePasses,
  webuiEnterpriseFeatureKeys,
} from "./smoke"
import { License } from "../../packages/platform-core/src/schemas/license"
import { rustSpecs } from "./steps"
import { buildPatterns, dockerfileFindings, isScannable, scanText } from "./static-scan"
import { communityFiles, enterpriseCopyLines, isDockerfile, stripManifest } from "./tree"

const editions: Editions = parseEditions({
  schemaVersion: 1,
  enterpriseRoot: "ee",
  communityExport: { excludePaths: ["ee", ".github/workflows/enterprise-test.yml"] },
  enterprise: [
    { id: "example-feature", path: "ee/example-feature", npm: "@vindcom/example-feature", crate: null },
    { id: "gateway-enterprise", path: "ee/gateway-enterprise", npm: null, crate: "gateway-enterprise" },
  ],
})

describe("editions registry", () => {
  it("rejects an export list that does not exclude the Enterprise root", () => {
    expect(() =>
      parseEditions({ enterpriseRoot: "ee", communityExport: { excludePaths: ["other"] }, enterprise: [] }),
    ).toThrow("must include the enterpriseRoot")
  })

  it("rejects traversal in registry paths", () => {
    expect(() =>
      parseEditions({ enterpriseRoot: "ee", communityExport: { excludePaths: ["ee", "../x"] }, enterprise: [] }),
    ).toThrow("repository-relative")
  })

  it("reads the Svelte flag of an Enterprise npm entry and defaults it to false", () => {
    const parsed = parseEditions({
      enterpriseRoot: "ee",
      communityExport: { excludePaths: ["ee"] },
      enterprise: [
        { id: "views", path: "ee/views", npm: "@example/views", crate: null, svelte: true },
        { id: "plain", path: "ee/plain", npm: "@example/plain", crate: null },
      ],
    })
    expect(parsed.enterprise.map((entry) => entry.svelte)).toEqual([true, false])
  })

  it("rejects a Svelte flag that is not a boolean", () => {
    expect(() =>
      parseEditions({
        enterpriseRoot: "ee",
        communityExport: { excludePaths: ["ee"] },
        enterprise: [{ id: "views", path: "ee/views", npm: "@example/views", crate: null, svelte: "yes" }],
      }),
    ).toThrow("svelte must be a boolean")
  })

  it("rejects a Svelte flag on an entry without an npm package", () => {
    expect(() =>
      parseEditions({
        enterpriseRoot: "ee",
        communityExport: { excludePaths: ["ee"] },
        enterprise: [{ id: "views", path: "ee/views", npm: null, crate: "views", svelte: true }],
      }),
    ).toThrow("svelte requires an npm package")
  })

  it("excludes the Enterprise tree and listed files but not look-alike paths", () => {
    expect(isExcluded("ee/example-feature/src/index.ts", editions.excludePaths)).toBe(true)
    expect(isExcluded(".github/workflows/enterprise-test.yml", editions.excludePaths)).toBe(true)
    expect(isExcluded("eex/file.ts", editions.excludePaths)).toBe(false)
    expect(isExcluded("packages/ee/file.ts", editions.excludePaths)).toBe(false)
    expect(communityFiles(["ee/a.ts", "packages/a.ts", ".github/workflows/test.yml"], editions)).toEqual([
      "packages/a.ts",
      ".github/workflows/test.yml",
    ])
  })

  it("excludes every directory that carries the exclusion marker, and the marker itself", () => {
    const tracked = [
      "notes/.community-exclude",
      "notes/a.md",
      "notes/deep/b.md",
      "notesheet.md",
      "packages/a.ts",
      "tools/agents/.community-exclude",
      "tools/agents/x.md",
      "tools/readme.md",
    ]
    expect(communityFiles(tracked, editions)).toEqual(["notesheet.md", "packages/a.ts", "tools/readme.md"])
  })
})

describe("Community transforms", () => {
  it("detects single-line COPY instructions whose source is Enterprise without rewriting anything", () => {
    const dockerfile = [
      "FROM base AS build",
      "COPY packages ./packages",
      "COPY ee ./ee",
      "COPY ee/bots/slack/package.json ./ee/bots/slack/",
      "COPY --from=build /app/ee/example-feature/migrations ./example-feature-migrations",
      "COPY --from=build /app/packages/admin-console/build ./build",
      'RUN for m in ee/*/package.json; do [ -f "$m" ] || continue; done',
    ].join("\n")
    const found = enterpriseCopyLines(dockerfile, editions.excludePaths)
    expect(found).toEqual([
      "COPY ee ./ee",
      "COPY ee/bots/slack/package.json ./ee/bots/slack/",
      "COPY --from=build /app/ee/example-feature/migrations ./example-feature-migrations",
    ])
    expect(isDockerfile("packages/admin-console/Dockerfile")).toBe(true)
    expect(isDockerfile("deploy/admin.Dockerfile")).toBe(true)
  })

  it("strips Enterprise dependencies and workspaces without touching the input", () => {
    const manifest = {
      name: "root",
      workspaces: { packages: ["packages/*", "ee/*", "ee/bots/*"], catalog: { zod: "4" } },
      dependencies: { "@vindcom/example-feature": "workspace:*", zod: "catalog:" },
      devDependencies: { prettier: "3" },
    }
    const stripped = stripManifest(manifest, new Set(["@vindcom/example-feature"]), editions.excludePaths)
    expect(stripped.workspaces).toEqual({ packages: ["packages/*"], catalog: { zod: "4" } })
    expect(stripped.dependencies).toEqual({ zod: "catalog:" })
    expect(stripped.devDependencies).toEqual({ prettier: "3" })
    expect(manifest.dependencies["@vindcom/example-feature"]).toBe("workspace:*")
  })
})

describe("static scan", () => {
  const patterns = buildPatterns(editions)

  it("finds Enterprise specifiers, paths and crates in code", () => {
    const findings = scanText(
      "packages/x/src/a.ts",
      [
        'import { x } from "@vindcom/example-feature/server"',
        'const dir = join(root, "../../ee/example-feature")',
        "use gateway_enterprise::scanner;",
        'gateway-enterprise = { path = "../../ee/gateway-enterprise" }',
        'const safe = "@vindcom/example-feature-community"',
        "const free = 'free/form'",
        'let canon = canonicalise_command_word("t\\ee");',
        '"edition_label_note": "edition:ce / edition:ee requested"',
        'configSigningSecret: "ee".repeat(32)',
      ].join("\n"),
      patterns,
      [],
    )
    expect(findings.map((finding) => [finding.line, finding.kind])).toEqual([
      [1, "npm"],
      [2, "path"],
      [3, "crate"],
      [4, "path"],
      [4, "crate"],
    ])
  })

  it("treats excluded dot-directories as directories, not file names", () => {
    const dotDirEditions = parseEditions({
      enterpriseRoot: "ee",
      communityExport: { excludePaths: ["ee", ".cursor", ".mcp.json"] },
      enterprise: [],
    })
    const findings = scanText(
      "packages/x/src/a.ts",
      [
        "cursor: () => session().cursor(),",
        '".cursor": "FolderCursor",',
        'const rule = join(root, ".cursor/rules/a.mdc")',
        'const config = join(root, ".mcp.json")',
        "const other = '.mcp.jsonc'",
      ].join("\n"),
      buildPatterns(dotDirEditions),
      [],
    )
    expect(findings.map((finding) => finding.line)).toEqual([3, 4])
  })

  it("honours allowlist entries per file and line text", () => {
    const allowlist = [{ file: "scripts/x.sh", contains: "ee/deploy", reason: "guarded" }]
    const text = 'if [ -f "ee/deploy/a.yml" ]; then\nCOPY ee ./ee'
    expect(scanText("scripts/x.sh", text, patterns, allowlist).map((finding) => finding.line)).toEqual([])
    expect(scanText("scripts/x.sh", 'if [ -f "ee/deploy/a.yml" ]\ncat ee/bots/x', patterns, allowlist)).toHaveLength(1)
  })

  it("flags Dockerfile COPY instructions that read the Enterprise tree", () => {
    const findings = dockerfileFindings("packages/x/Dockerfile", "COPY packages ./packages\nCOPY ee ./ee", editions, [])
    expect(findings.map((finding) => finding.line)).toEqual([2])
    expect(dockerfileFindings("packages/x/notes.txt", "COPY ee ./ee", editions, [])).toEqual([])
  })

  it("scans code, config, docs and dotfiles but not binaries or bun.lock", () => {
    expect(isScannable("packages/a/src/x.ts")).toBe(true)
    expect(isScannable("packages/gateway/Cargo.lock")).toBe(true)
    expect(isScannable("packages/admin-console/Dockerfile")).toBe(true)
    expect(isScannable("docs/a.md")).toBe(true)
    expect(isScannable(".dockerignore")).toBe(true)
    expect(isScannable("packages/admin-console/migrations/0001.sql")).toBe(true)
    expect(isScannable("assets/brand/ellmgate-logo-alt.png")).toBe(false)
    expect(isScannable("bun.lock")).toBe(false)
  })
})

describe("lockfile diff", () => {
  const before = parseBunLock(`{
    "lockfileVersion": 1,
    "workspaces": {
      "": { "name": "root", "dependencies": { "@vindcom/example-feature": "workspace:*", "zod": "4", }, },
      "ee/example-feature": { "name": "@vindcom/example-feature", "dependencies": { "pg-only": "1", "zod": "4" } },
      "packages/app": { "name": "app", "dependencies": { "left": "1" } },
    },
    "packages": {
      "@vindcom/example-feature": ["@vindcom/example-feature@workspace:ee/example-feature"],
      "app": ["app@workspace:packages/app"],
      "zod": ["zod@4.0.0", "", {}, "sha"],
      "pg-only": ["pg-only@1.0.0", "", { "dependencies": { "deep": "1" } }, "sha"],
      "deep": ["deep@1.0.0", "", {}, "sha"],
      "left": ["left@1.0.0", "", {}, "sha"],
    },
  }`)

  it("strips trailing commas outside strings only", () => {
    expect(JSON.parse(stripTrailingCommas('{"a": ",}", "b": [1, 2,],}'))).toEqual({ a: ",}", b: [1, 2] })
  })

  it("accepts removals inside the Enterprise closure", () => {
    const after = parseBunLock(`{
      "workspaces": { "": { "name": "root", "dependencies": { "zod": "4" } }, "packages/app": { "name": "app", "dependencies": { "left": "1" } } },
      "packages": { "app": ["app@workspace:packages/app"], "zod": ["zod@4.0.0", "", {}, "sha"], "left": ["left@1.0.0", "", {}, "sha"] }
    }`)
    const diff = diffLockfiles(before, after, ["ee"], new Set(["@vindcom/example-feature"]))
    expect([...diff.removedPackages].sort()).toEqual(["@vindcom/example-feature", "deep", "pg-only"])
    expect(diff.unexpectedRemovals).toEqual([])
    expect(diff.unexpectedWorkspaceRemovals).toEqual([])
  })

  it("accepts a nested entry that moved to the top level at the same version", () => {
    const nestedBefore = parseBunLock(`{
      "workspaces": { "": { "name": "root", "dependencies": { "csv": "1", "ent": "1" } } },
      "packages": {
        "csv": ["csv@1.0.0", "", { "dependencies": { "iconv": "0.6" } }, "sha"],
        "ent": ["ent@1.0.0", "", { "dependencies": { "iconv": "0.7" } }, "sha"],
        "iconv": ["iconv@0.7.2", "", {}, "sha"],
        "csv/iconv": ["iconv@0.6.3", "", {}, "sha"],
      },
    }`)
    const hoisted = parseBunLock(`{
      "workspaces": { "": { "name": "root", "dependencies": { "csv": "1" } } },
      "packages": {
        "csv": ["csv@1.0.0", "", { "dependencies": { "iconv": "0.6" } }, "sha"],
        "iconv": ["iconv@0.6.3", "", {}, "sha"],
      },
    }`)
    const diff = diffLockfiles(nestedBefore, hoisted, ["ee"], new Set(["ent"]))
    expect(diff.removedPackages).toEqual(["ent", "csv/iconv"])
    expect(diff.unexpectedRemovals).toEqual([])
  })

  it("flags removal of a package Community still needs", () => {
    const after = parseBunLock(`{
      "workspaces": { "": { "name": "root", "dependencies": { "zod": "4" } } },
      "packages": { "zod": ["zod@4.0.0", "", {}, "sha"] }
    }`)
    const diff = diffLockfiles(before, after, ["ee"], new Set(["@vindcom/example-feature"]))
    expect([...diff.unexpectedRemovals].sort()).toEqual(["app", "left"])
    expect(diff.unexpectedWorkspaceRemovals).toEqual(["packages/app"])
  })

  it("lists every Enterprise workspace, dependency and package entry left in a lockfile", () => {
    const withNested: BunLock = {
      workspaces: {
        "": { name: "root", dependencies: { "@vindcom/example-feature": "workspace:*" } },
        "ee/example-feature": { name: "@vindcom/example-feature", dependencies: { ioredis: "5" } },
      },
      packages: {
        "@vindcom/example-feature": ["@vindcom/example-feature@workspace:ee/example-feature"],
        "@vindcom/example-feature/ioredis": ["ioredis@5.11.1", "", {}, "sha"],
        renamed: ["renamed@workspace:ee/renamed"],
        zod: ["zod@4.0.0", "", {}, "sha"],
      },
    }
    expect(enterpriseLockEntries(withNested, ["ee"], new Set(["@vindcom/example-feature"]))).toEqual([
      "workspace (root) depends on @vindcom/example-feature",
      "workspace ee/example-feature",
      "package @vindcom/example-feature",
      "package @vindcom/example-feature/ioredis",
      "package renamed",
    ])
  })

  it("passes a lockfile with only Community entries", () => {
    const community: BunLock = {
      workspaces: { "": { name: "root", dependencies: { zod: "4" } }, "packages/app": { name: "app" } },
      packages: { app: ["app@workspace:packages/app"], zod: ["zod@4.0.0", "", {}, "sha"] },
    }
    expect(enterpriseLockEntries(community, ["ee"], new Set(["@vindcom/example-feature"]))).toEqual([])
  })
})

describe("smoke expectations", () => {
  it("requires license_required with the edition requirement for an edition refusal", () => {
    const edition = { status: 403, code: LICENSE_REQUIRED, requirement: EDITION_REQUIREMENT }
    expect(probePasses({ kind: "edition-refusal" }, edition)).toBe(true)
    expect(probePasses({ kind: "edition-refusal" }, { status: 403, code: LICENSE_REQUIRED, requirement: null })).toBe(
      false,
    )
    expect(probePasses({ kind: "edition-refusal" }, { status: 403, code: null, requirement: null })).toBe(false)
    expect(probePasses({ kind: "edition-refusal" }, { status: 200, code: null, requirement: null })).toBe(false)
    expect(probePasses({ kind: "refused-without-session" }, { status: 401, code: null, requirement: null })).toBe(true)
    expect(probePasses({ kind: "licence-refusal" }, { status: 403, code: LICENSE_REQUIRED, requirement: null })).toBe(
      true,
    )
    expect(probePasses({ kind: "licence-refusal" }, edition)).toBe(false)
    expect(probePasses({ kind: "status", status: 200 }, { status: 200, code: null, requirement: null })).toBe(true)
    expect(probePasses({ kind: "not-served" }, { status: 404, code: null, requirement: null })).toBe(true)
    expect(probePasses({ kind: "not-served" }, { status: 401, code: null, requirement: null })).toBe(true)
    expect(probePasses({ kind: "not-served" }, { status: 200, code: null, requirement: null })).toBe(false)
    expect(probePasses({ kind: "not-served" }, { status: 500, code: null, requirement: null })).toBe(false)
  })
})

describe("smoke binaries", () => {
  it("treats a missing or empty binary as not built", () => {
    const dir = createScratchDirSync("ecc-binary-")
    try {
      const empty = join(dir.path, "empty.exe")
      const built = join(dir.path, "built.exe")
      writeFileSync(empty, "")
      writeFileSync(built, "MZ")
      expect(isUsableBinary(join(dir.path, "missing.exe"))).toBe(false)
      expect(isUsableBinary(empty)).toBe(false)
      expect(isUsableBinary(built)).toBe(true)
    } finally {
      removeScratchDirSync(dir)
    }
  })
})

describe("rust targets", () => {
  it("enables local transport only for the Rust tests that need loopback fixtures", () => {
    const specs = rustSpecs("/repo", { CI: "1" })
    const envFor = (name: string) => specs.find((spec) => spec.name === name)?.env
    for (const crate of ["gateway", "engine", "tui", "desktop-oidc"]) {
      expect(envFor(`cargo test ${crate}`)).toMatchObject({ CI: "1", NODE_ENV: "test", ELLMGATE_ENV: "development" })
      expect(envFor(`cargo build ${crate}`)).toEqual({ CI: "1" })
      expect(envFor(`cargo clippy ${crate}`)).toEqual({ CI: "1" })
    }
    expect(envFor("cargo test engine")?.ELLMGATE_ALLOW_LOCAL_HTTP).toBe("true")
    expect(envFor("cargo test gateway")?.ELLMGATE_ALLOW_LOCAL_HTTP).toBeUndefined()
    expect(envFor("cargo test platform-log")).toEqual({ CI: "1" })
  })

  it("checks Desktop in its own target directory so its sidecar placeholders never replace built binaries", () => {
    const specs = rustSpecs("/repo", { CARGO_TARGET_DIR: join("/t", "target") })
    const desktop = specs.find((spec) => spec.name === "cargo check desktop")
    const engine = specs.find((spec) => spec.name === "cargo build engine")
    expect(desktop?.env?.CARGO_TARGET_DIR).toBe(join("/t", "target", "desktop-check"))
    expect(engine?.env?.CARGO_TARGET_DIR).toBe(join("/t", "target"))
  })

  it("builds, tests and lints every standalone Community crate with its own lockfile", () => {
    const specs = rustSpecs("/repo", { CARGO_TARGET_DIR: join("/t", "target") })
    const argvFor = (name: string) => specs.find((spec) => spec.name === name)?.argv
    expect(specs.map((spec) => spec.name)).toEqual([
      "cargo build gateway",
      "cargo test gateway",
      "cargo clippy gateway",
      "cargo build engine",
      "cargo test engine",
      "cargo clippy engine",
      "cargo build tui",
      "cargo test tui",
      "cargo clippy tui",
      "cargo build platform-log",
      "cargo test platform-log",
      "cargo clippy platform-log",
      "cargo build desktop-oidc",
      "cargo test desktop-oidc",
      "cargo clippy desktop-oidc",
      "cargo build product-version",
      "cargo test product-version",
      "cargo clippy product-version",
      "cargo build windows-resource",
      "cargo test windows-resource",
      "cargo clippy windows-resource",
      "cargo build process-self",
      "cargo test process-self",
      "cargo clippy process-self",
      "cargo check desktop",
    ])
    expect(argvFor("cargo test platform-log")).toEqual(["cargo", "test", "--locked", "--all-features"])
    expect(argvFor("cargo clippy platform-log")).toEqual([
      "cargo",
      "clippy",
      "--locked",
      "--all-targets",
      "--all-features",
      "--",
      "-D",
      "warnings",
    ])
    expect(argvFor("cargo test desktop-oidc")).toEqual(["cargo", "test", "--locked"])
    expect(specs.find((spec) => spec.name === "cargo test desktop-oidc")?.cwd).toBe(
      join("/repo", "packages/desktop-oidc"),
    )
    expect(specs.find((spec) => spec.name === "cargo test platform-log")?.env?.CARGO_TARGET_DIR).toBe(
      join("/t", "target"),
    )
  })
})

describe("smoke Enterprise absence", () => {
  const npmNames = enterpriseNpmNames(editions)

  it("flags only the bundle files that carry Enterprise code markers", () => {
    const files = [
      { path: "assets/index.js", content: "const label = 'Web search'" },
      { path: "assets/wiki.js", content: "fetch('/api/v1/wiki/sections?scope=team')" },
      { path: "assets/consent.js", content: "post('/api/v1/sessions/' + id + '/memory-consent')" },
      { path: "assets/routes.js", content: "route('/wiki/:pageSlug')" },
      { path: "assets/package.js", content: "import('@vindcom/example-feature')" },
    ]
    expect(enterpriseMarkersIn(files, npmNames)).toEqual([
      "assets/wiki.js",
      "assets/consent.js",
      "assets/routes.js",
      "assets/package.js",
    ])
    expect(enterpriseMarkersIn(files.slice(0, 1), npmNames)).toEqual([])
  })

  const featureKeys = webuiEnterpriseFeatureKeys()
  const featureKey = featureKeys[0] ?? ""
  const featureLabel = License.FEATURE_CATALOG.find((entry) => entry.key === featureKey)?.label ?? ""

  it("derives one Enterprise feature key for the WebUI Enterprise routes from the licence catalogue", () => {
    expect(featureKeys.length).toBe(1)
    expect(featureLabel.length).toBeGreaterThan(0)
  })

  it.each([
    ["the console nav route", () => `{href:"/wiki",feature:"${featureKey}"}`],
    ["the licence feature catalogue entry", () => `{key:"${featureKey}",label:"${featureLabel}",minTier:"enterprise"}`],
    ["a licence feature list", () => `features:['${featureKey}']`],
    ["a wiki route path", () => "'/wiki/' + slug"],
    ["a wiki route template literal", () => "navigate(`/wiki?page=${slug}`)"],
    ["a wiki route with a fragment", () => 'href="/wiki#top"'],
  ])("flags %s", (_label, content) => {
    expect(enterpriseMarkersIn([{ path: "assets/index.js", content: content() }], npmNames)).toEqual([
      "assets/index.js",
    ])
  })

  it.each([
    ["an unquoted schema key", () => `extensions:{${featureKey}:z.object({enabled:z.boolean()})}`],
    [
      "the Shiki wikitext language chunk",
      () => 'aliases:["mediawiki","wiki"],import:(()=>import("./wikitext-BaRWL9sq.js"))',
    ],
    ["the Mermaid parser help link", () => "see: https://en.wikipedia.org/wiki/LL_parser#Left_factoring."],
    ["a quoted Wikipedia URL", () => '"https://en.wikipedia.org/wiki/Markdown"'],
    ["a path that only starts with wiki", () => '"/wikipedia"'],
    ["a camel-case word that contains the feature key", () => `"${featureKey}ful"`],
  ])("does not flag %s", (_label, content) => {
    expect(enterpriseMarkersIn([{ path: "assets/index.js", content: content() }], npmNames)).toEqual([])
  })

  it("reads the section keys from the last line of the probe output", () => {
    expect(agentConfigSectionKeys("warn: enterprise module load failed\n[]\n")).toEqual([])
    expect(agentConfigSectionKeys('["exampleExtension"]')).toEqual(["exampleExtension"])
    expect(agentConfigSectionKeys("not json")).toBeNull()
    expect(agentConfigSectionKeys('{"exampleExtension":true}')).toBeNull()
    expect(agentConfigSectionKeys("[1]")).toBeNull()
  })
})
