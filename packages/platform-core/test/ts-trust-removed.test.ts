import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"

const ROOT = path.resolve(import.meta.dir, "../../..")
const SELF = path
  .relative(ROOT, import.meta.path)
  .split(path.sep)
  .join("/")
const SCAN_ROOTS = ["packages/", "sdks/", "scripts/", "packaging/", "script/"]
const SOURCE_FILE = /\.(ts|tsx|mts|cts|js|mjs|cjs|svelte)$/
const VENDORED = /(^|\/)node_modules\//

const BANNED: ReadonlyArray<{ readonly name: string; readonly pattern: RegExp }> = [
  { name: "ConfigTrustStore", pattern: /\bConfigTrustStore\b/ },
  { name: "verifyBootstrap", pattern: /\bverifyBootstrap\b/ },
  { name: "verifyConfig", pattern: /\bverifyConfig\b/ },
  { name: "EnrollmentClient", pattern: /\bEnrollmentClient\b/ },
  { name: "PayloadExtractor", pattern: /\bPayloadExtractor\b/ },
  { name: "config-trust-store module", pattern: /security\/config-trust-store/ },
  { name: "enrollment-client module", pattern: /enrollment\/enrollment-client/ },
  { name: "payload-extractor module", pattern: /enrollment\/payload-extractor/ },
  { name: "config-poller module", pattern: /config\/config-poller/ },
  { name: "config-stream module", pattern: /config\/config-stream/ },
]

const VERIFICATION_INTERNALS =
  /platform-core\/(?:src\/)?(?:security\/(?:config-signature|deployment-recovery|config-trust-store)|enrollment\/user-key-verify)\b/
const CLIENT_ONLY_INTERNALS = /platform-core\/(?:src\/)?security\/config-integrity\b/

const BOUNDARIES: ReadonlyArray<{ readonly prefix: string; readonly forbidden: readonly RegExp[] }> = [
  { prefix: "packages/desktop/", forbidden: [VERIFICATION_INTERNALS, CLIENT_ONLY_INTERNALS] },
  { prefix: "sdks/vscode/", forbidden: [VERIFICATION_INTERNALS, CLIENT_ONLY_INTERNALS] },
  { prefix: "packages/webui/", forbidden: [VERIFICATION_INTERNALS, CLIENT_ONLY_INTERNALS] },
]

const IMPORT_SPECIFIER = /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)["'`]([^"'`]+)["'`]/gm

const REMOVED_FILES = [
  "packages/platform-core/src/security/config-trust-store.ts",
  "packages/platform-core/src/enrollment/enrollment-client.ts",
  "packages/platform-core/src/enrollment/payload-extractor.ts",
  "packages/platform-core/src/security/enrollment-payload.ts",
  "packages/platform-core/src/config/config-poller.ts",
  "packages/platform-core/src/config/config-stream.ts",
  "packages/desktop/src/config-trust.ts",
  "packages/desktop/src-tauri/src/config_trust.rs",
  "packages/platform-core/src/enrollment/enrolled-console.ts",
  "sdks/vscode/src/enterprise/enrolled-console-store.ts",
]

function repositoryFiles(): string[] {
  const listed = Bun.spawnSync(["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
    cwd: ROOT,
  })
  if (listed.exitCode !== 0) throw new Error("git ls-files failed; the guard needs a git checkout")
  return new TextDecoder()
    .decode(listed.stdout)
    .split("\0")
    .filter((file) => file.length > 0)
}

function sources(): Array<{ readonly file: string; readonly text: string }> {
  return repositoryFiles()
    .filter((file) => SCAN_ROOTS.some((root) => file.startsWith(root)))
    .filter((file) => SOURCE_FILE.test(file) && !VENDORED.test(file) && file !== SELF)
    .filter((file) => existsSync(path.join(ROOT, file)))
    .map((file) => ({ file, text: readFileSync(path.join(ROOT, file), "utf8") }))
}

function importSpecifiers(text: string): string[] {
  return [...text.matchAll(IMPORT_SPECIFIER)].map((match) => match[1] ?? "")
}

describe("TypeScript trust verification stays deleted (the Rust engine is the single implementation)", () => {
  const files = sources()

  it("scans committed generated sources and the script and packaging trees", () => {
    expect(files.some(({ file }) => file.startsWith("packages/sdk/js/src/generated/"))).toBe(true)
    expect(files.some(({ file }) => file.startsWith("packaging/"))).toBe(true)
  })

  it("has no TypeScript or JavaScript source that reintroduces trust verification or enrolment code", () => {
    const hits = files.flatMap(({ file, text }) =>
      BANNED.filter((banned) => banned.pattern.test(text)).map((banned) => `${file}: ${banned.name}`),
    )
    expect(hits).toEqual([])
  })

  it("keeps configuration verification internals out of the clients", () => {
    const hits = files.flatMap(({ file, text }) => {
      const boundary = BOUNDARIES.find((entry) => file.startsWith(entry.prefix))
      if (!boundary) return []
      return importSpecifiers(text)
        .filter((specifier) => boundary.forbidden.some((pattern) => pattern.test(specifier)))
        .map((specifier) => `${file}: ${specifier}`)
    })
    expect(hits).toEqual([])
  })

  it("guards every client that talks to the engine", () => {
    const clients = ["packages/desktop/", "sdks/vscode/", "packages/webui/"]
    const guarded = clients.filter((prefix) =>
      BOUNDARIES.some((entry) => entry.prefix === prefix && entry.forbidden.includes(CLIENT_ONLY_INTERNALS)),
    )
    expect(guarded).toEqual(clients)
  })

  it("recognises a forbidden import however it is written", () => {
    const samples = [
      'import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"',
      'const m = await import("@vindcom/platform-core/security/deployment-recovery")',
      'import "../../platform-core/src/security/config-signature"',
      'import { UserKeyVerify } from "@vindcom/platform-core/enrollment/user-key-verify"',
    ]
    for (const sample of samples) {
      expect(importSpecifiers(sample).some((specifier) => VERIFICATION_INTERNALS.test(specifier))).toBe(true)
    }
  })

  it("keeps the deleted trust modules deleted", () => {
    expect(REMOVED_FILES.filter((file) => existsSync(path.join(ROOT, file)))).toEqual([])
  })
})
