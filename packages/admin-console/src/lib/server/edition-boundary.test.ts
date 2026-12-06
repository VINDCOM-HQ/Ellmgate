import { describe, expect, it } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { isEnterpriseSpecifier, readEnterpriseNpmSpecifiers } from "@ellmgate-ai/util/vite-optional-enterprise"

const SRC_DIR = join(import.meta.dir, "..", "..")
const REPO_ROOT = join(SRC_DIR, "..", "..", "..")
const ENTERPRISE_PACKAGES = readEnterpriseNpmSpecifiers(join(REPO_ROOT, "editions.json"))

const SCANNED_EXTENSIONS = [".ts", ".js", ".svelte"]

const LOADER_DIR = "lib/server/enterprise/loaders/"

const UI_LOADER_DIR = "lib/enterprise-ui/loaders/"

const LOADER_DIRS = [LOADER_DIR, UI_LOADER_DIR] as const

const CONSOLE_UI_DECLARATIONS = "admin-console-ui-enterprise-modules.d.ts"

const IMPORT_PATTERNS = [
  /\bfrom\s+["']([^"']+)["']/g,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  /\bimport\s+["']([^"']+)["']/g,
  /\bdeclare\s+module\s+["']([^"']+)["']/g,
]

type Reference = { readonly file: string; readonly specifier: string; readonly kind: "import" | "declaration" }

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) return walk(full)
    return SCANNED_EXTENSIONS.some((extension) => entry.name.endsWith(extension)) ? [full] : []
  })
}

function sourcePath(file: string): string {
  return relative(SRC_DIR, file).split(sep).join("/")
}

function referencesIn(file: string, source: string): Reference[] {
  return IMPORT_PATTERNS.flatMap((pattern) =>
    [...source.matchAll(pattern)]
      .map((match) => match[1] ?? "")
      .filter((specifier) => isEnterpriseSpecifier(specifier, ENTERPRISE_PACKAGES))
      .map((specifier) => ({
        file,
        specifier,
        kind: pattern.source.startsWith("\\bdeclare") ? ("declaration" as const) : ("import" as const),
      })),
  )
}

function enterpriseReferences(): Reference[] {
  return walk(SRC_DIR).flatMap((file) => referencesIn(sourcePath(file), readFileSync(file, "utf8")))
}

function isAllowed(reference: Reference): boolean {
  if (reference.kind === "declaration") {
    return !reference.file.includes("/") && reference.file.endsWith(".d.ts")
  }
  return LOADER_DIRS.some((dir) => reference.file.startsWith(dir)) && !reference.file.endsWith(".test.ts")
}

const STATIC_MODULE_STATEMENT = /\b(import|export)\s+(type\s+)?[^;]*?\bfrom\s+["']([^"']+)["']/g

const ANY_STATIC_MODULE_STATEMENT = /\b(?:import|export)\s+[^;()]*?\bfrom\s+["']([^"']+)["']/g

function staticEnterpriseSpecifiers(source: string): string[] {
  return [...source.matchAll(ANY_STATIC_MODULE_STATEMENT)]
    .map((match) => match[1] ?? "")
    .filter((specifier) => isEnterpriseSpecifier(specifier, ENTERPRISE_PACKAGES))
}

function dynamicImportsOnly(file: string): boolean {
  const source = readFileSync(join(SRC_DIR, file), "utf8")
  return ![...source.matchAll(STATIC_MODULE_STATEMENT)].some(
    (match) => match[2] === undefined && isEnterpriseSpecifier(match[3] ?? "", ENTERPRISE_PACKAGES),
  )
}

describe("Community/Enterprise edition boundary", () => {
  it("reads the Enterprise npm packages from editions.json", () => {
    expect(ENTERPRISE_PACKAGES.length).toBeGreaterThan(0)
    expect(ENTERPRISE_PACKAGES.every((name) => name.startsWith("@"))).toBe(true)
  })

  it("reaches Enterprise packages only from the loader modules and ambient declarations", () => {
    const violations = enterpriseReferences()
      .filter((reference) => !isAllowed(reference))
      .map((reference) => `${reference.file} -> ${reference.specifier}`)
    expect(violations).toEqual([])
  })

  it("keeps loader imports dynamic so a missing package fails closed at request time", () => {
    const loaderFiles = [
      ...new Set(
        enterpriseReferences()
          .filter((reference) => reference.kind === "import")
          .map((reference) => reference.file),
      ),
    ]
    expect(loaderFiles.length).toBeGreaterThan(0)
    expect(loaderFiles.filter((file) => !dynamicImportsOnly(file))).toEqual([])
  })

  it("keeps the Enterprise UI loaders free of any static Enterprise import, including type imports", () => {
    const uiLoaderDir = join(SRC_DIR, UI_LOADER_DIR)
    expect(existsSync(uiLoaderDir)).toBe(true)
    const violations = walk(uiLoaderDir).flatMap((file) =>
      staticEnterpriseSpecifiers(readFileSync(file, "utf8")).map((specifier) => `${sourcePath(file)} -> ${specifier}`),
    )
    expect(violations).toEqual([])
  })

  it("keeps the console UI ambient declarations at the source root", () => {
    expect(existsSync(join(SRC_DIR, CONSOLE_UI_DECLARATIONS))).toBe(true)
  })

  it("finds Enterprise imports inside every Svelte script block", () => {
    const [specifier] = ENTERPRISE_PACKAGES
    const component = [
      '<script module lang="ts">',
      `  export { helper } from "${specifier}/module-helper"`,
      "</script>",
      '<script lang="ts">',
      `  import View from "${specifier}/views/page"`,
      `  const lazy = () => import("${specifier}/views/lazy")`,
      "</script>",
      "<View />",
    ].join("\n")
    const references = referencesIn("routes/example/+page.svelte", component)
    expect(references.map((reference) => reference.specifier)).toEqual([
      `${specifier}/module-helper`,
      `${specifier}/views/page`,
      `${specifier}/views/lazy`,
    ])
    expect(references.every((reference) => !isAllowed(reference))).toBe(true)
  })

  it("allows an Enterprise import only from the two loader directories", () => {
    const [specifier] = ENTERPRISE_PACKAGES
    const at = (file: string): Reference => ({ file, specifier: `${specifier}/x`, kind: "import" })
    expect(isAllowed(at(`${LOADER_DIR}example.ts`))).toBe(true)
    expect(isAllowed(at(`${UI_LOADER_DIR}example.ts`))).toBe(true)
    expect(isAllowed(at(`${UI_LOADER_DIR}example.test.ts`))).toBe(false)
    expect(isAllowed(at("lib/enterprise-ui/view-loader.ts"))).toBe(false)
    expect(isAllowed(at("lib/components/EnterpriseViewHost.svelte"))).toBe(false)
  })

  it("loads evaluations only through the Enterprise evaluations loader", () => {
    const references = enterpriseReferences()
    const loaderImports = references.filter(
      (reference) => reference.kind === "import" && reference.file === `${LOADER_DIR}evaluations.ts`,
    )
    expect(loaderImports.length).toBe(1)
    const specifier = loaderImports[0]?.specifier
    expect(references.filter((reference) => reference.kind === "import" && reference.specifier === specifier)).toEqual(
      loaderImports,
    )
    expect(references.some((reference) => reference.kind === "declaration" && reference.specifier === specifier)).toBe(
      true,
    )
  })

  it("declares every Enterprise module the loaders import", () => {
    const references = enterpriseReferences()
    const declared = new Set(references.filter((r) => r.kind === "declaration").map((r) => r.specifier))
    const undeclared = references
      .filter((reference) => reference.kind === "import" && !declared.has(reference.specifier))
      .map((reference) => `${reference.file} -> ${reference.specifier}`)
    expect(undeclared).toEqual([])
  })
})
