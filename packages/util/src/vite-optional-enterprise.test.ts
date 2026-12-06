import { describe, expect, it } from "bun:test"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { createScratchDirSync, removeScratchDirSync } from "../../platform-core/src/testing/scratch-dir"
import {
  UNAVAILABLE_ENTERPRISE_MODULE_CODE,
  UNAVAILABLE_ENTERPRISE_MODULE_PREFIX,
  isEnterpriseSpecifier,
  optionalEnterprisePlugin,
  enterpriseSvelteSourcePlugin,
  enterpriseTailwindSourcePlugin,
  optionalEnterprisePluginFromEditions,
  parseEnterpriseNpmSpecifiers,
  parseEnterpriseSvelteEntries,
  parseEnterpriseUiEntries,
  readEnterpriseSvelteSpecifiers,
  type EnterpriseResolveContext,
  type EnterpriseResolveResult,
} from "./vite-optional-enterprise"

const MANIFEST = JSON.stringify({
  schemaVersion: 1,
  enterprise: [
    { id: "premium", kind: "npm", npm: "@example/premium" },
    { id: "premium-crate", kind: "cargo", npm: null },
    { id: "pending", kind: "npm", npm: null },
    { id: "premium-core", kind: "npm", npm: "@example/premium-core" },
    { id: "premium-ui", kind: "npm", npm: "@example/premium-ui", path: "premium/premium-ui", svelte: true },
    { id: "premium-crate-ui", kind: "cargo", npm: null, path: "premium/crate-ui", svelte: true },
    { id: "premium-web", kind: "npm", npm: "@example/premium-web", path: "premium/premium-web", webui: true },
  ],
})

function context(result: EnterpriseResolveResult): EnterpriseResolveContext & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    async resolve(source) {
      calls.push(source)
      return result
    },
  }
}

describe("parseEnterpriseNpmSpecifiers", () => {
  it("returns only npm entries that name a package", () => {
    expect(parseEnterpriseNpmSpecifiers(MANIFEST)).toEqual([
      "@example/premium",
      "@example/premium-core",
      "@example/premium-ui",
      "@example/premium-web",
    ])
  })

  it("rejects a manifest without an enterprise list", () => {
    expect(() => parseEnterpriseNpmSpecifiers("{}")).toThrow()
  })
})

describe("isEnterpriseSpecifier", () => {
  const packages = ["@example/premium"]

  it("matches the package and its subpaths", () => {
    expect(isEnterpriseSpecifier("@example/premium", packages)).toBe(true)
    expect(isEnterpriseSpecifier("@example/premium/console", packages)).toBe(true)
  })

  it("does not match a package that only shares a prefix", () => {
    expect(isEnterpriseSpecifier("@example/premium-extra", packages)).toBe(false)
    expect(isEnterpriseSpecifier("@vindcom/platform-core/x", packages)).toBe(false)
  })
})

describe("optionalEnterprisePlugin", () => {
  const plugin = optionalEnterprisePlugin({ packages: ["@example/premium"] })

  it("runs before other resolvers", () => {
    expect(plugin.enforce).toBe("pre")
  })

  it("ignores specifiers that are not Enterprise packages", async () => {
    const ctx = context({ id: "/x.ts" })
    expect(await plugin.resolveId.call(ctx, "zod", "/a.ts")).toBeNull()
    expect(ctx.calls).toEqual([])
  })

  it("passes through an Enterprise module that resolves", async () => {
    const ctx = context({ id: "/repo/premium/src/console/index.ts" })
    expect(await plugin.resolveId.call(ctx, "@example/premium/console", "/a.ts")).toEqual({
      id: "/repo/premium/src/console/index.ts",
    })
    expect(ctx.calls).toEqual(["@example/premium/console"])
  })

  it("substitutes a throwing virtual module when the Enterprise module is absent", async () => {
    const ctx = context(null)
    const id = await plugin.resolveId.call(ctx, "@example/premium/console", "/a.ts")
    expect(id).toBe(`${UNAVAILABLE_ENTERPRISE_MODULE_PREFIX}@example/premium/console`)
    expect(plugin.load(String(id))).toBe(UNAVAILABLE_ENTERPRISE_MODULE_CODE)
  })

  it("leaves other modules to the default loader", () => {
    expect(plugin.load("/repo/src/a.ts")).toBeNull()
  })

  it("emits code whose evaluation throws without naming a path", () => {
    const evaluate = new Function(UNAVAILABLE_ENTERPRISE_MODULE_CODE)
    let failure: unknown = null
    try {
      evaluate()
    } catch (error) {
      failure = error
    }
    expect(failure).toBeInstanceOf(Error)
    expect(String(failure)).not.toMatch(/[\\/]src[\\/]|node_modules|ee[\\/]/)
  })
})

describe("optionalEnterprisePluginFromEditions", () => {
  it("reads the Enterprise packages from the repository editions.json", async () => {
    const editionsPath = path.join(import.meta.dir, "..", "..", "..", "editions.json")
    const [firstPackage] = parseEnterpriseNpmSpecifiers(readFileSync(editionsPath, "utf8"))
    expect(firstPackage).toBeDefined()
    const specifier = `${firstPackage}/console`
    const plugin = optionalEnterprisePluginFromEditions(editionsPath)
    const ctx = context(null)
    expect(await plugin.resolveId.call(ctx, specifier, undefined)).toBe(
      `${UNAVAILABLE_ENTERPRISE_MODULE_PREFIX}${specifier}`,
    )
    expect(await plugin.resolveId.call(ctx, "@vindcom/platform-core/x", undefined)).toBeNull()
  })
})

describe("parseEnterpriseSvelteEntries", () => {
  it("returns only npm entries flagged as Svelte, with their paths", () => {
    expect(parseEnterpriseSvelteEntries(MANIFEST)).toEqual([{ npm: "@example/premium-ui", path: "premium/premium-ui" }])
  })

  it("rejects a Svelte flag that is not a boolean", () => {
    const manifest = JSON.stringify({ enterprise: [{ id: "x", kind: "npm", npm: "@example/x", svelte: "yes" }] })
    expect(() => parseEnterpriseSvelteEntries(manifest)).toThrow()
  })

  it("rejects a Svelte entry with an unsafe path", () => {
    const manifest = JSON.stringify({
      enterprise: [{ id: "x", kind: "npm", npm: "@example/x", path: "../outside", svelte: true }],
    })
    expect(() => parseEnterpriseSvelteEntries(manifest)).toThrow()
  })
})

describe("parseEnterpriseUiEntries", () => {
  it("returns only npm entries flagged for the WebUI surface", () => {
    expect(parseEnterpriseUiEntries(MANIFEST, "webui")).toEqual([
      { npm: "@example/premium-web", path: "premium/premium-web" },
    ])
  })

  it("keeps the Svelte and WebUI surfaces apart", () => {
    expect(parseEnterpriseUiEntries(MANIFEST, "svelte")).toEqual(parseEnterpriseSvelteEntries(MANIFEST))
  })

  it("rejects a WebUI flag that is not a boolean", () => {
    const manifest = JSON.stringify({ enterprise: [{ id: "x", kind: "npm", npm: "@example/x", webui: 1 }] })
    expect(() => parseEnterpriseUiEntries(manifest, "webui")).toThrow()
  })

  it("finds the WebUI Enterprise extension in the repository registry", () => {
    const editionsPath = path.join(import.meta.dir, "..", "..", "..", "editions.json")
    const entries = parseEnterpriseUiEntries(readFileSync(editionsPath, "utf8"), "webui")
    const npmPackages = parseEnterpriseNpmSpecifiers(readFileSync(editionsPath, "utf8"))
    expect(entries).toHaveLength(1)
    expect(entries.every((entry) => npmPackages.includes(entry.npm))).toBe(true)
  })
})

describe("readEnterpriseSvelteSpecifiers", () => {
  it("lists the Svelte Enterprise packages of the repository registry", () => {
    const editionsPath = path.join(import.meta.dir, "..", "..", "..", "editions.json")
    const specifiers = readEnterpriseSvelteSpecifiers(editionsPath)
    expect(specifiers.length).toBeGreaterThan(0)
    const npmPackages = parseEnterpriseNpmSpecifiers(readFileSync(editionsPath, "utf8"))
    expect(specifiers.every((specifier) => npmPackages.includes(specifier))).toBe(true)
  })
})

describe("enterpriseSvelteSourcePlugin", () => {
  const CSS = '@import "tailwindcss";\n'

  function withRepo(run: (root: string) => void): void {
    const scratch = createScratchDirSync("vite-svelte-source")
    const root = scratch.path
    try {
      mkdirSync(path.join(root, "console", "src"), { recursive: true })
      writeFileSync(path.join(root, "editions.json"), MANIFEST)
      run(root)
    } finally {
      removeScratchDirSync(scratch)
    }
  }

  function transform(root: string, code: string, id: string): string | null {
    const plugin = enterpriseSvelteSourcePlugin({
      editionsPath: path.join(root, "editions.json"),
      repoRoot: root,
      cssFile: path.join(root, "console", "src", "app.css"),
    })
    return plugin.transform(code, id)
  }

  it("runs before Tailwind compiles the stylesheet", () => {
    withRepo((root) => {
      const plugin = enterpriseSvelteSourcePlugin({
        editionsPath: path.join(root, "editions.json"),
        repoRoot: root,
        cssFile: path.join(root, "console", "src", "app.css"),
      })
      expect(plugin.enforce).toBe("pre")
    })
  })

  it("adds a Tailwind source for a Svelte Enterprise package that is present", () => {
    withRepo((root) => {
      mkdirSync(path.join(root, "premium", "premium-ui", "src"), { recursive: true })
      const cssFile = path.join(root, "console", "src", "app.css")
      const output = transform(root, CSS, `${cssFile}?direct`)
      expect(output).toBe(`${CSS}@source "../../premium/premium-ui/src";\n`)
    })
  })

  it("leaves the stylesheet unchanged when no Svelte Enterprise package is present", () => {
    withRepo((root) => {
      const cssFile = path.join(root, "console", "src", "app.css")
      expect(transform(root, CSS, cssFile)).toBeNull()
    })
  })

  it("ignores every other module", () => {
    withRepo((root) => {
      mkdirSync(path.join(root, "premium", "premium-ui", "src"), { recursive: true })
      expect(transform(root, CSS, path.join(root, "console", "src", "other.css"))).toBeNull()
    })
  })
})

describe("enterpriseTailwindSourcePlugin", () => {
  const CSS = '@import "tailwindcss";\n'

  function withRepo(run: (root: string) => void): void {
    const scratch = createScratchDirSync("vite-webui-source")
    try {
      mkdirSync(path.join(scratch.path, "web", "src"), { recursive: true })
      writeFileSync(path.join(scratch.path, "editions.json"), MANIFEST)
      run(scratch.path)
    } finally {
      removeScratchDirSync(scratch)
    }
  }

  function plugin(root: string, surface: "svelte" | "webui") {
    return enterpriseTailwindSourcePlugin({
      editionsPath: path.join(root, "editions.json"),
      repoRoot: root,
      cssFile: path.join(root, "web", "src", "index.css"),
      surface,
    })
  }

  it("adds a Tailwind source for a WebUI Enterprise package that is present", () => {
    withRepo((root) => {
      mkdirSync(path.join(root, "premium", "premium-web", "src"), { recursive: true })
      mkdirSync(path.join(root, "premium", "premium-ui", "src"), { recursive: true })
      const cssFile = path.join(root, "web", "src", "index.css")
      expect(plugin(root, "webui").transform(CSS, cssFile)).toBe(`${CSS}@source "../../premium/premium-web/src";\n`)
    })
  })

  it("leaves the stylesheet unchanged in a Community tree without the package", () => {
    withRepo((root) => {
      expect(plugin(root, "webui").transform(CSS, path.join(root, "web", "src", "index.css"))).toBeNull()
    })
  })

  it("names the plugin after its surface and runs before Tailwind", () => {
    withRepo((root) => {
      expect(plugin(root, "webui").name).toBe("ellmgate-enterprise-webui-source")
      expect(plugin(root, "webui").enforce).toBe("pre")
      expect(plugin(root, "svelte").name).toBe("ellmgate-enterprise-svelte-source")
    })
  })
})
