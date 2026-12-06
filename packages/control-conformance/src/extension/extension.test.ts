import { afterEach, describe, expect, it } from "bun:test"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { enterpriseContributions, liftCaseBlocks, mergeContributions, Pack } from "../case/pack"
import { findLeaks, scrub, stateNeedles } from "../runner/leaks"
import { blockPorts, LEGACY_PORTS } from "../stack/ports"
import { freshState, loadState, type StackState } from "../stack/state"
import {
  type ExtensionContext,
  type ExtensionSidecar,
  type ExtensionTools,
  loadStackExtension,
  NO_STACK_EXTENSION_REASON,
  STACK_EXTENSION_HOOK_FILE,
  stackExtensionHookPaths,
  type StackExtensionHook,
  toStackExtensionHook,
} from "./hook"
import {
  extensionBlockIssues,
  extensionBlocksOf,
  extensionContext,
  extensionNeedles,
  neededExtension,
  requireExtension,
  sidecarHealthUrl,
  sidecarKey,
  usesExtension,
  withExtensionSecrets,
} from "./runtime"

const dirs: ScratchDir[] = []

function scratch(files: Readonly<Record<string, string>> = {}): string {
  const dir = createScratchDirSync("cc-extension")
  dirs.push(dir)
  for (const [path, content] of Object.entries(files)) {
    const target = join(dir.path, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content)
  }
  return dir.path
}

afterEach(() => {
  for (const dir of dirs.splice(0)) removeScratchDirSync(dir)
})

function editions(paths: readonly string[]): string {
  return JSON.stringify({
    schemaVersion: 1,
    enterpriseRoot: "pro",
    communityExport: { excludePaths: ["pro"] },
    enterprise: paths.map((path, index) => ({ id: `module-${index}`, path, kind: "npm", npm: null, crate: null })),
  })
}

const TOOLS: ExtensionTools = {
  childEnv: (extra) => ({ PATH: "/bin", ...extra }),
  run: () => ({ ok: true, output: "" }),
  waitForHttp: async () => true,
}

const SIDECAR: ExtensionSidecar = {
  name: "sidecar",
  title: "The example sidecar",
  argv: ["bun", "--no-env-file", "runtime.ts", "serve"],
  cwd: "/repo/pro/example",
  env: { B: "2", A: "1" },
  marker: "runtime.ts serve --port 20011",
  healthPath: "/health",
  startTimeoutMs: 60_000,
}

const DECLARATIONS = {
  secrets: [
    { name: "databasePassword", label: "the example database password" },
    { name: "serviceToken", label: "the example service token" },
  ],
  databases: [{ name: "example_controls_test", role: "example_controls", passwordSecret: "databasePassword" }],
}

function hookModule(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...DECLARATIONS,
    validate: (blocks: Readonly<Record<string, unknown>>) =>
      Object.keys(blocks)
        .filter((name) => name !== "example")
        .map((name) => `the ${name} block is unknown`),
    consoleEnv: (context: ExtensionContext) => ({ EXAMPLE_PORT: String(context.port) }),
    gatewayEnv: () => ({ EXAMPLE_GATEWAY: "1" }),
    sidecar: () => SIDECAR,
    prepare: async () => undefined,
    ...overrides,
  }
}

function hook(overrides: Record<string, unknown> = {}): StackExtensionHook {
  return toStackExtensionHook(hookModule(overrides), "example-hook.ts")
}

function withSecrets(state: StackState): StackState {
  let counter = 0
  return withExtensionSecrets(state, DECLARATIONS, () => {
    counter += 1
    return String(counter).repeat(64).slice(0, 64)
  })
}

describe("stack extension hook discovery", () => {
  it("finds no hook without an edition registry or in a Community tree", async () => {
    expect(stackExtensionHookPaths(scratch({ "package.json": "{}" }))).toEqual([])
    const community = scratch({ "editions.json": editions(["pro/example"]) })
    expect(stackExtensionHookPaths(community)).toEqual([])
    expect(await loadStackExtension(community)).toBeNull()
    expect(() => requireExtension(null)).toThrow(NO_STACK_EXTENSION_REASON)
  })

  it("finds the hook of a registered Enterprise module under the enterprise root only", () => {
    const root = scratch({
      "editions.json": editions(["pro/example", "elsewhere/x"]),
      [join("pro/example", STACK_EXTENSION_HOOK_FILE)]: "",
      [join("elsewhere/x", STACK_EXTENSION_HOOK_FILE)]: "",
    })
    expect(stackExtensionHookPaths(root)).toEqual([join(root, "pro/example", STACK_EXTENSION_HOOK_FILE)])
  })

  it("refuses more than one hook", async () => {
    const root = scratch({
      "editions.json": editions(["pro/a", "pro/b"]),
      [join("pro/a", STACK_EXTENSION_HOOK_FILE)]: "",
      [join("pro/b", STACK_EXTENSION_HOOK_FILE)]: "",
    })
    await expect(loadStackExtension(root)).rejects.toThrow("more than one")
  })
})

describe("stack extension hook exports", () => {
  it("accepts a module with every function and valid declarations", () => {
    const loaded = hook()
    expect(loaded.secrets.map((secret) => secret.name)).toEqual(["databasePassword", "serviceToken"])
    expect(loaded.databases[0]?.extensions).toEqual([])
  })

  it("refuses a module missing a function", () => {
    expect(() => hook({ prepare: undefined })).toThrow("does not export")
    expect(() => toStackExtensionHook(null, "x.ts")).toThrow("does not export")
  })

  it("refuses duplicate secrets, an undeclared password secret and unsafe database names", () => {
    const twice = [...DECLARATIONS.secrets, DECLARATIONS.secrets[0]]
    expect(() => hook({ secrets: twice })).toThrow("secret names must be unique")
    const database = DECLARATIONS.databases[0]
    expect(() => hook({ databases: [{ ...database, passwordSecret: "missing" }] })).toThrow("is not a declared secret")
    expect(() => hook({ databases: [{ ...database, name: "example_controls" }] })).toThrow("_test")
    expect(() => hook({ databases: [{ ...database, role: "Example; DROP" }] })).toThrow()
    expect(() => hook({ databases: [{ ...database, extensions: ["vector; DROP"] }] })).toThrow()
  })

  it("checks the sidecar the hook describes", () => {
    const context = extensionContext(
      { repoRoot: "/repo", dir: "/state", logDir: "/state/logs", state: withSecrets(freshState({})) },
      hook(),
      TOOLS,
    )
    expect(hook().sidecar(context, "t").name).toBe("sidecar")
    expect(() => hook({ sidecar: () => ({ ...SIDECAR, name: "Bad Name" }) }).sidecar(context, "t")).toThrow()
    expect(() => hook({ sidecar: () => ({ ...SIDECAR, healthPath: "health" }) }).sidecar(context, "t")).toThrow()
  })
})

describe("extension case blocks", () => {
  it("lifts only the pack's declared blocks out of a case", () => {
    const lifted = liftCaseBlocks({ id: "x", example: { a: 1 }, other: 2 }, ["example"])
    expect(lifted.spec).toEqual({ id: "x", other: 2 })
    expect(lifted.extensionBlocks).toEqual({ example: { a: 1 } })
    expect(liftCaseBlocks([1], ["example"])).toEqual({ spec: [1], extensionBlocks: {} })
  })

  it("is needed only when a case carries a block", () => {
    expect(neededExtension([])).toBe(false)
    expect(neededExtension([{}, { extensionBlocks: {} }, { extensionBlocks: { example: undefined } }])).toBe(false)
    expect(neededExtension([{}, { extensionBlocks: { example: {} } }])).toBe(true)
    expect(usesExtension({ extensionBlocks: "nope" })).toBe(false)
    expect(extensionBlocksOf({ extensionBlocks: { example: 1, gone: undefined } })).toEqual({ example: 1 })
  })

  it("reports every block issue with its case id, and every block case without a hook", () => {
    const specs = [
      { id: "a", extensionBlocks: { example: {} } },
      { id: "b", extensionBlocks: { stray: {} } },
      { id: "c", extensionBlocks: {} },
    ]
    expect(extensionBlockIssues(hook(), specs)).toEqual(["b: the stray block is unknown"])
    expect(extensionBlockIssues(null, specs)).toEqual([
      `a: ${NO_STACK_EXTENSION_REASON}`,
      `b: ${NO_STACK_EXTENSION_REASON}`,
    ])
  })

  it("refuses a pack block that reuses a case field name", () => {
    expect(Pack.Contributions.safeParse({ caseBlocks: ["request"] }).success).toBe(false)
    expect(Pack.Contributions.safeParse({ caseBlocks: ["example"] }).success).toBe(true)
  })
})

describe("pack contributions", () => {
  it("merges and de-duplicates what every pack contributes", () => {
    const merged = mergeContributions([
      Pack.Contributions.parse({ caseBlocks: ["example"], personaTools: ["web_fetch"] }),
      Pack.Contributions.parse({ entitlement: { features: ["extraFeature"], modules: ["extra-module"] } }),
      Pack.Contributions.parse({ personaTools: ["web_fetch"] }),
    ])
    expect(merged).toEqual({
      caseBlocks: ["example"],
      entitlement: { features: ["extraFeature"], modules: ["extra-module"] },
      personaTools: ["web_fetch"],
    })
  })

  it("reads the contributions of the Enterprise packs only, and none in a Community tree", () => {
    const manifest = (contributes: unknown) =>
      JSON.stringify({ id: "pro", cases: "cases", controls: "controls", edition: "enterprise", contributes })
    const root = scratch({
      "editions.json": editions(["pro/pack"]),
      "pro/pack/control-conformance.pack.json": manifest({ entitlement: { features: ["extraFeature"] } }),
    })
    expect(enterpriseContributions(root).entitlement.features).toEqual(["extraFeature"])
    expect(enterpriseContributions(scratch({ "editions.json": editions([]) }))).toEqual(Pack.NO_CONTRIBUTIONS)
  })
})

describe("extension secrets and state", () => {
  it("mints each declared secret once and keeps the stored value on later runs", () => {
    const fresh = freshState({})
    const first = withSecrets(fresh)
    expect(fresh.extension.secrets).toEqual({})
    expect(first.extension.secrets.databasePassword).toEqual({
      label: "the example database password",
      value: "1".repeat(64),
    })
    const again = withExtensionSecrets(first, DECLARATIONS, () => "f".repeat(64))
    expect(again.extension.secrets).toEqual(first.extension.secrets)
  })

  it("scrubs and scans every extension secret by its label", () => {
    const state = withSecrets(freshState({}))
    const needles = stateNeedles(state)
    expect(extensionNeedles(state).map((needle) => needle.label)).toEqual([
      "the example database password",
      "the example service token",
    ])
    const values = Object.values(state.extension.secrets).map((secret) => secret.value)
    const scrubbed = scrub(values.join(" "), needles)
    for (const value of values) expect(scrubbed).not.toContain(value)
    const dir = scratch({ "sidecar.log": state.extension.secrets.serviceToken?.value ?? "" })
    expect(findLeaks([join(dir, "sidecar.log")], needles).map((leak) => leak.label)).toEqual([
      "the example service token",
    ])
  })

  it("gives the hook its port, the console origin, the scripted provider, its secrets and role database URLs", () => {
    const state = withSecrets(freshState({}))
    const context = extensionContext({ repoRoot: "/repo", dir: "/state", logDir: "/logs", state }, hook(), TOOLS)
    expect(context.port).toBe(LEGACY_PORTS.extension)
    expect(context.consoleOrigin).toBe("http://127.0.0.1:5310")
    expect(context.providerUrl).toBe(`http://127.0.0.1:${LEGACY_PORTS.upstream}`)
    expect(context.redisUrl).toBe("redis://127.0.0.1:56390")
    expect(context.secrets.serviceToken).toBe(state.extension.secrets.serviceToken?.value)
    expect(context.databaseUrls.example_controls_test).toContain("/example_controls_test")
    expect(context.databaseUrls.example_controls_test).toContain(`example_controls:${"1".repeat(64)}@`)
    expect(sidecarHealthUrl(state, SIDECAR)).toBe(`http://127.0.0.1:${LEGACY_PORTS.extension}/health`)
  })

  it("refuses a database URL before its password secret exists", () => {
    expect(() => extensionContext({ repoRoot: "/r", dir: "/s", logDir: "/l", state: freshState({}) }, hook())).toThrow(
      "has not been created",
    )
  })

  it("keys the sidecar on its argv, folder, marker and environment, whatever the variable order", () => {
    const same = { ...SIDECAR, env: { A: "1", B: "2" } }
    expect(sidecarKey(same)).toBe(sidecarKey(SIDECAR))
    expect(sidecarKey({ ...SIDECAR, env: { A: "1", B: "3" } })).not.toBe(sidecarKey(SIDECAR))
    expect(sidecarKey({ ...SIDECAR, argv: [...SIDECAR.argv, "--x"] })).not.toBe(sidecarKey(SIDECAR))
  })

  it("reads a state file written before the extension and its port, and drops retired fields", () => {
    const dir = scratch()
    const fresh = freshState({})
    const ports = Object.fromEntries(Object.entries(LEGACY_PORTS).filter(([role]) => role !== "extension"))
    writeFileSync(
      join(dir, "state.json"),
      JSON.stringify({
        version: 1,
        ports: { ...ports, retiredPort: 5399 },
        secrets: { ...fresh.secrets, retiredSecret: "a".repeat(64) },
        external: fresh.external,
        retiredFlag: true,
      }),
    )
    const loaded = loadState(dir)
    expect(loaded?.ports.extension).toBe(5319)
    expect(loaded?.extension).toEqual({ secrets: {}, databases: [], console: false, sidecarKey: null })
    expect(Object.keys(loaded?.secrets ?? {})).not.toContain("retiredSecret")
    expect(Object.keys(loaded?.ports ?? {})).not.toContain("retiredPort")
    expect(Object.keys(loaded ?? {})).not.toContain("retiredFlag")
  })

  it("gives an older per-folder state file the extension port inside its own block", () => {
    const dir = scratch()
    const fresh = freshState({})
    const ports = Object.fromEntries(Object.entries(blockPorts(21_008)).filter(([role]) => role !== "extension"))
    writeFileSync(
      join(dir, "state.json"),
      JSON.stringify({ version: 1, ports, secrets: fresh.secrets, external: fresh.external }),
    )
    expect(loadState(dir)?.ports.extension).toBe(blockPorts(21_008).extension)
    expect(blockPorts(21_008).extension).toBeLessThan(21_008 + 16)
  })
})
