import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { isUnderMarkedDirectory, markedDirectories } from "../../../scripts/community/exclude-marker"

const ROOT = path.resolve(import.meta.dir, "../../..")
const SELF = path
  .relative(ROOT, import.meta.path)
  .split(path.sep)
  .join("/")

const ALLOWED_FILES = new Set([SELF])
const BINARY =
  /\.(png|jpe?g|gif|ico|icns|webp|woff2?|ttf|otf|eot|pdf|zip|gz|tgz|wasm|exe|dll|so|dylib|node|pack|lockb|mp4|webm|mov|bin|dump)$/i
const NEGATIVE_TEST = /\.test\.(ts|tsx|js|mjs)$/
const MDM_INSTALLER =
  /^(packaging\/mdm\/|packaging\/linux\/deb\/postinst$|packaging\/linux\/rpm\/post\.sh$|packaging\/macos\/scripts\/postinstall$|docs\/architecture\/enterprise-core\/device-enrolment-lifecycle\.md$)/

const MDM_DOCUMENTATION: ReadonlyMap<string, string> = new Map([
  [
    "docs/architecture/admin-console/admin-guide/device-enrollment.md",
    "admin guide for the enrolment token dialog, whose bulk route names the ELLMGATE_TOKEN_FILE installer property",
  ],
  [
    "packages/admin-console/src/lib/components/enrollment/enrollment-instructions.ts",
    "console MDM rollout step for bulk enrolment tokens, which tells admins to pass the ELLMGATE_TOKEN_FILE installer property",
  ],
  [
    "docs/architecture/release-artefacts.md",
    "documents how the deb, rpm and pkg installers redeem the ELLMGATE_TOKEN_FILE installer property",
  ],
  [
    "packages/webdocs/src/content/docs/admin-console/enrolled-device-adoption.mdx",
    "public copy of the enrolled device adoption guide and its ELLMGATE_TOKEN_FILE installer property",
  ],
  [
    "packages/webdocs/src/content/docs/admin-console/mdm-deployment.mdx",
    "public MDM deployment guide documenting the ELLMGATE_TOKEN_FILE installer property",
  ],
])

type Banned = { readonly name: string; readonly pattern: RegExp; readonly allowed?: (file: string) => boolean }

const BANNED: readonly Banned[] = [
  { name: "packages/ellmgate path", pattern: /packages\/ellmgate(?![-\w])/ },
  { name: "@opentui/ dependency", pattern: /@opentui\// },
  { name: "ellmgate-cli- release asset", pattern: /ellmgate-cli-/ },
  { name: "ellmgate --port server launch", pattern: /ellmgate --port/ },
  { name: "_EXTENSION_ELLMGATE_ environment", pattern: /_EXTENSION_ELLMGATE_/ },
  { name: "/lsp/consent route", pattern: /\/lsp\/consent/ },
  { name: "hono-openapi", pattern: /hono-openapi/ },
  {
    name: "ELLMGATE_TOKEN_FILE",
    pattern: /ELLMGATE_TOKEN_FILE/,
    allowed: (file) => NEGATIVE_TEST.test(file) || MDM_INSTALLER.test(file) || MDM_DOCUMENTATION.has(file),
  },
]

function repositoryFiles(): string[] {
  const listed = Bun.spawnSync(["git", "ls-files", "--cached", "-z"], {
    cwd: ROOT,
  })
  if (listed.exitCode !== 0) throw new Error("git ls-files failed; the guard needs a git checkout")
  return new TextDecoder()
    .decode(listed.stdout)
    .split("\0")
    .filter((file) => file.length > 0)
}

function scanned(): Array<{ readonly file: string; readonly text: string }> {
  const files = repositoryFiles()
  const marked = markedDirectories(files)
  return files
    .filter((file) => !ALLOWED_FILES.has(file) && !isUnderMarkedDirectory(file, marked))
    .filter((file) => !BINARY.test(file) && !file.includes("node_modules/"))
    .filter((file) => existsSync(path.join(ROOT, file)))
    .map((file) => ({ file, text: readFileSync(path.join(ROOT, file), "utf8") }))
}

const SOURCE_FILE = /\.(ts|tsx|mts|cts|js|mjs|cjs|svelte)$/
const PLUGIN_SDK = "@ellmgate-ai/plugin"

function packageManifests(): Array<{ readonly file: string; readonly json: Record<string, unknown> }> {
  return repositoryFiles()
    .filter((file) => (file === "package.json" || file.endsWith("/package.json")) && !file.includes("node_modules/"))
    .filter((file) => existsSync(path.join(ROOT, file)))
    .map((file) => ({ file, json: JSON.parse(readFileSync(path.join(ROOT, file), "utf8")) as Record<string, unknown> }))
}

function declaresDependency(json: Record<string, unknown>, name: string): boolean {
  return ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].some((section) => {
    const deps = json[section]
    return typeof deps === "object" && deps !== null && name in deps
  })
}

function workspaceNames(): Array<{ readonly file: string; readonly name: string }> {
  return repositoryFiles()
    .filter((file) => file.startsWith("packages/") && file.endsWith("/package.json") && !file.includes("node_modules/"))
    .filter((file) => existsSync(path.join(ROOT, file)))
    .map((file) => {
      const parsed: unknown = JSON.parse(readFileSync(path.join(ROOT, file), "utf8"))
      const name = typeof parsed === "object" && parsed !== null && "name" in parsed ? parsed.name : undefined
      return { file, name: typeof name === "string" ? name : "" }
    })
}

describe("legacy Bun CLI stays deleted (the Rust TUI and engine replace it)", () => {
  const files = scanned()

  it("removed the legacy package directory", () => {
    expect(existsSync(path.join(ROOT, "packages/ellmgate"))).toBe(false)
  })

  it("removed the JavaScript plugin SDK and the JavaScript custom tools", () => {
    expect(existsSync(path.join(ROOT, "packages/plugin"))).toBe(false)
    expect(
      repositoryFiles().filter((file) => file.startsWith(".ellmgate/tool/") && existsSync(path.join(ROOT, file))),
    ).toEqual([])
    expect(
      packageManifests()
        .filter(({ json }) => declaresDependency(json, PLUGIN_SDK))
        .map(({ file }) => file),
    ).toEqual([])
    const importers = files
      .filter(({ file }) => SOURCE_FILE.test(file) && file !== SELF)
      .filter(({ text }) => text.includes(`"${PLUGIN_SDK}`) || text.includes(`'${PLUGIN_SDK}`))
      .map(({ file }) => file)
    expect(importers).toEqual([])
  })

  it("has no workspace package named ellmgate", () => {
    expect(workspaceNames().filter(({ name }) => name === "ellmgate")).toEqual([])
  })

  it("scans source, configuration, workflows and docs", () => {
    const scannedFiles = new Set(files.map(({ file }) => file))
    expect(scannedFiles.has("package.json")).toBe(true)
    expect(scannedFiles.has("README.md")).toBe(true)
    expect(files.some(({ file }) => file.startsWith(".github/workflows/"))).toBe(true)
    expect(files.some(({ file }) => file.startsWith("packages/ellmgate-engine/"))).toBe(true)
  })

  it("has no reference to the legacy CLI outside the historical allowlist", () => {
    const hits = files.flatMap(({ file, text }) =>
      BANNED.filter((banned) => banned.pattern.test(text) && !(banned.allowed?.(file) ?? false)).map(
        (banned) => `${file}: ${banned.name}`,
      ),
    )
    expect(hits).toEqual([])
  })

  it("allows the installer token file only in installers, negative tests and the named MDM documentation", () => {
    const tokenFile = BANNED.find((banned) => banned.name === "ELLMGATE_TOKEN_FILE")
    const allows = (file: string) => tokenFile?.allowed?.(file) ?? false
    expect([...MDM_DOCUMENTATION.keys()].every(allows)).toBe(true)
    expect([...MDM_DOCUMENTATION.values()].every((reason) => reason.length > 0)).toBe(true)
    expect(allows("docs/guides/admin-console/44-other-guide.md")).toBe(false)
    expect(allows("packages/webdocs/src/content/docs/admin-console/other-guide.mdx")).toBe(false)
    expect(allows("packages/ellmgate-engine/src/main.rs")).toBe(false)
    expect(allows("packaging/linux/deb/postinst")).toBe(true)
    expect(allows("packaging/linux/rpm/post.sh")).toBe(true)
    expect(allows("packaging/macos/scripts/postinstall")).toBe(true)
    expect(allows("packaging/linux/deb/other-script")).toBe(false)
  })

  it("recognises the banned forms and spares the Rust packages", () => {
    const pathPattern = BANNED[0]?.pattern ?? /$^/
    expect(pathPattern.test("bun run --cwd packages/ellmgate dev")).toBe(true)
    expect(pathPattern.test("packages/ellmgate/src/index.ts")).toBe(true)
    expect(pathPattern.test("packages/ellmgate-engine/README.md")).toBe(false)
    expect(pathPattern.test("packages/ellmgate-tui")).toBe(false)
  })
})
