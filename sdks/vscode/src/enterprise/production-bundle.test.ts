import { describe, expect, it } from "bun:test"
import path from "path"
import type { BuildOptions, BuildResult, Plugin } from "esbuild"
import { z } from "zod"

const packageRoot = path.join(import.meta.dir, "../..")

const BundleConfig = z.object({
  hostDefines: z.custom<(production: boolean) => unknown>((value) => typeof value === "function"),
  workspacePackagesPlugin: z.custom<Plugin>((value) => typeof value === "object" && value !== null),
})

const EsbuildApi = z.object({
  build: z.custom<(options: BuildOptions & { write: false }) => Promise<BuildResult<{ write: false }>>>(
    (value) => typeof value === "function",
  ),
})

const config = BundleConfig.parse(await import(path.join(packageRoot, "esbuild.js")))
const esbuild = EsbuildApi.parse(await import(path.join(packageRoot, "node_modules/esbuild/lib/main.js")))
const hostDefines = (production: boolean): Record<string, string> =>
  z.record(z.string(), z.string()).parse(config.hostDefines(production))

const platformCore = path.join(import.meta.dir, "../../../../packages/platform-core/src")

async function bundle(options: BuildOptions): Promise<string> {
  const result = await esbuild.build({
    bundle: true,
    format: "cjs",
    platform: "node",
    minify: true,
    logLevel: "silent",
    external: ["zod"],
    plugins: [config.workspacePackagesPlugin],
    ...options,
    write: false,
  })
  return result.outputFiles.map((file) => file.text).join("\n")
}

describe("VS Code production bundle", () => {
  it("compiles the runtime seams out of production and development host bundles", () => {
    expect(hostDefines(true).ELLMGATE_RUNTIME_SEAMS).toBe("false")
    expect(hostDefines(false).ELLMGATE_RUNTIME_SEAMS).toBe("false")
  })

  it("drops the seam reader from the keychain helper client", async () => {
    const code = await bundle({
      entryPoints: [path.join(platformCore, "security/keychain-helper-client.ts")],
      define: hostDefines(true),
    })
    expect(code).not.toContain("Reflect.get(globalThis")
  })

  it("refuses to bundle platform-core test helpers", async () => {
    const attempt = bundle({
      stdin: { contents: 'import "@vindcom/platform-core/testing/seams"', resolveDir: import.meta.dir, loader: "ts" },
      define: hostDefines(true),
    })
    await expect(attempt).rejects.toThrow(/testing/)
  })
})

const DEVELOPMENT_ONLY = [
  ".extensionMode",
  ".ELLMGATE_DEV_SERVER_URL",
  ".ELLMGATE_DEV_SERVER_PASSWORD",
  ".ELLMGATE_DEV_SERVER_USERNAME",
  ".ELLMGATE_SSO_FLOW",
  ".XDG_RUNTIME_DIR",
]

async function extensionBundle(production: boolean): Promise<string> {
  return bundle({
    entryPoints: [path.join(packageRoot, "src/extension.ts")],
    external: ["vscode", "bun", "bun:ffi", "bun:sqlite"],
    define: hostDefines(production),
  })
}

describe("VS Code release decision", () => {
  it("fixes the release build at bundle time", () => {
    expect(hostDefines(true).ELLMGATE_RELEASE_BUILD).toBe("true")
    expect(hostDefines(false).ELLMGATE_RELEASE_BUILD).toBe("false")
  })

  it("leaves no development branch in the production extension bundle", async () => {
    const code = await extensionBundle(true)
    expect(DEVELOPMENT_ONLY.filter((marker) => code.includes(marker))).toEqual([])
  }, 60_000)

  it("keeps the development branches in a development bundle", async () => {
    const code = await extensionBundle(false)
    expect(DEVELOPMENT_ONLY.filter((marker) => !code.includes(marker))).toEqual([])
  }, 60_000)
})
