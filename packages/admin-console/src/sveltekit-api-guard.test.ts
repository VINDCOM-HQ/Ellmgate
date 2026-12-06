import { describe, expect, it } from "bun:test"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = fileURLToPath(new URL("..", import.meta.url))
const SCANNED_DIRS = ["src", "e2e", "scripts", "test"]
const SOURCE_FILE = /\.(?:svelte|ts|js|mjs)$/
const SELF = "src/sveltekit-api-guard.test.ts"

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === "node_modules" ? [] : sourceFiles(path)
    return SOURCE_FILE.test(name) ? [path] : []
  })
}

const FILES = SCANNED_DIRS.flatMap((dir) => sourceFiles(join(ROOT, dir)))
  .map((path) => ({ path: relative(ROOT, path).replaceAll("\\", "/"), text: readFileSync(path, "utf8") }))
  .filter((file) => file.path !== SELF)

function offenders(pattern: RegExp, only: (path: string) => boolean = () => true): string[] {
  return FILES.filter((file) => only(file.path) && pattern.test(file.text)).map((file) => file.path)
}

const IMPORT_CONTEXT = String.raw`(?:\bfrom\s*|\bimport\s*\(?\s*|\bimport\s+|mock\.module\(\s*)`

const isSvelte = (path: string): boolean => path.endsWith(".svelte")

describe("SvelteKit APIs removed in Kit 3", () => {
  it("no module imports $app/stores; page state comes from $app/state", () => {
    expect(offenders(/["']\$app\/stores["']/)).toEqual([])
  })

  it("no Svelte component reads the $page store", () => {
    expect(offenders(/\$page\b/, isSvelte)).toEqual([])
  })
})

describe("SvelteKit APIs deprecated in Kit 3", () => {
  it("environment flags come from $app/env, not $app/environment", () => {
    expect(offenders(/["']\$app\/environment["']/)).toEqual([])
  })

  it("components refresh loads with refreshAll(), not invalidateAll()", () => {
    expect(offenders(/import\s*\{[^}]*\binvalidateAll\b[^}]*\}\s*from\s*["']\$app\/navigation["']/)).toEqual([])
  })
})

describe("SvelteKit configuration", () => {
  it("lives in the sveltekit() options in vite.config.ts; Kit 3 no longer reads svelte.config.js", () => {
    expect(existsSync(join(ROOT, "svelte.config.js"))).toBe(false)
    expect(readFileSync(join(ROOT, "vite.config.ts"), "utf8")).toMatch(/sveltekit\(\s*\{[\s\S]*adapter: adapter\(\)/)
  })
})

describe("runtime dependencies", () => {
  it("application code never imports vite, which is a build-time devDependency", () => {
    const appCode = (path: string): boolean =>
      path.startsWith("src/") && !/\.test(?:-support)?\.ts$|\.test-fixture\.ts$/.test(path)
    expect(offenders(/from\s*["']vite["']|import\(\s*["']vite["']\s*\)/, appCode)).toEqual([])
  })
})

describe("SvelteKit 3 module resolution and config", () => {
  it("imports library code through the #lib subpath, never the removed $lib alias", () => {
    expect(offenders(new RegExp(`${IMPORT_CONTEXT}["']\\$lib(?:/|["'])`))).toEqual([])
  })

  it("gives every #lib import an explicit module extension", () => {
    const extensionless = FILES.flatMap((file) =>
      [...file.text.matchAll(new RegExp(`${IMPORT_CONTEXT}["'](#lib/[^"']+)["']`, "g"))]
        .map((match) => match[1] ?? "")
        .filter((specifier) => !/\.(?:js|ts|svelte|json|css)$/.test(specifier))
        .map((specifier) => `${file.path}: ${specifier}`),
    )
    expect(extensionless).toEqual([])
  })

  it("declares #lib in package.json imports and extends the generated $app/tsconfig", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
      imports?: Record<string, string>
      engines?: { node?: string }
    }
    expect(pkg.imports?.["#lib/*"]).toBe("./src/lib/*")
    expect(pkg.engines?.node).toBe(">=22.17")
    const tsconfig = JSON.parse(readFileSync(join(ROOT, "tsconfig.json"), "utf8")) as { extends?: string }
    expect(tsconfig.extends).toBe("$app/tsconfig")
  })

  it("takes hook types from @sveltejs/kit/hooks", () => {
    const hooks = readFileSync(join(ROOT, "src/hooks.server.ts"), "utf8")
    expect(hooks).toMatch(/import type \{[^}]*\bHandle\b[^}]*\} from "@sveltejs\/kit\/hooks"/)
    expect(hooks).not.toMatch(/from "@sveltejs\/kit"\s*$/m)
  })

  it("uses goto's Kit 3 options and goto({ shallow }) instead of the removed and deprecated ones", () => {
    expect(offenders(/\b(?:replaceState|keepFocus|noScroll|invalidateAll)\s*:/, isSvelte)).toEqual([])
    expect(
      offenders(/import\s*\{[^}]*\b(?:replaceState|pushState)\b[^}]*\}\s*from\s*["']\$app\/navigation["']/),
    ).toEqual([])
  })
})

describe("subpath imports replace the deprecated kit.alias", () => {
  it("no module imports through the ~ alias and vite.config.ts declares no alias", () => {
    expect(offenders(new RegExp(`${IMPORT_CONTEXT}["']~/`))).toEqual([])
    expect(readFileSync(join(ROOT, "vite.config.ts"), "utf8")).not.toMatch(/\balias\s*:/)
  })

  it("maps every # specifier the code uses in package.json imports", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { imports?: Record<string, string> }
    const declared = Object.keys(pkg.imports ?? {})
    const used = new Set(
      FILES.flatMap((file) =>
        [...file.text.matchAll(new RegExp(`${IMPORT_CONTEXT}["'](#[^"'/]+)(/[^"']*)?["']`, "g"))].map((match) =>
          match[2] ? `${match[1]}/*` : (match[1] ?? ""),
        ),
      ),
    )
    expect([...used].filter((specifier) => !declared.includes(specifier))).toEqual([])
  })
})

describe("environment variables under Kit 3", () => {
  it("reads private settings from process.env, not $env, whose Kit 3 shim only exposes variables declared with defineEnvVars", () => {
    expect(offenders(new RegExp(`${IMPORT_CONTEXT}["']\\$env/`))).toEqual([])
    expect(offenders(/require\(\s*["']\$env\//)).toEqual([])
  })
})
