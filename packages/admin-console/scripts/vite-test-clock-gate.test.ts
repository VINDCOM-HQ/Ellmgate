import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import { readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { build, createServer, type ConfigEnv, type Plugin, type Rolldown, type UserConfig } from "vite"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { TEST_CLOCK_BUILD_DEFINE, testClockGatePlugin } from "./vite-test-clock-gate"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const OFFSET_ENV = "ELLMGATE_TEST_CLOCK_OFFSET_FILE"
const PROBE_ID = "virtual:ellmgate-test-clock-probe"
const RESOLVED_PROBE_ID = `\0${PROBE_ID}`
const BUILD_TIMEOUT_MS = 120_000
const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000

type ConfigHook = (config: UserConfig, env: ConfigEnv) => UserConfig | null | void
type ProbeModule = { readonly nowMs: () => number }

let scratch: ScratchDir | undefined
let offsetFile = ""

beforeAll(() => {
  scratch = createScratchDirSync("ellmgate-test-clock-gate")
  offsetFile = path.join(scratch.path, "offset")
  writeFileSync(offsetFile, String(ONE_YEAR_MS))
})

afterEach(() => {
  delete process.env[OFFSET_ENV]
  Reflect.deleteProperty(globalThis, TEST_CLOCK_BUILD_DEFINE)
})

afterAll(() => {
  removeScratchDirSync(scratch)
})

function configHook(): ConfigHook {
  const hook = testClockGatePlugin().config
  if (typeof hook !== "function") throw new Error("the test clock gate plugin has no config hook")
  return hook as ConfigHook
}

function probePlugin(): Plugin {
  return {
    name: "ellmgate-test-clock-probe",
    enforce: "pre",
    resolveId: (id) => (id.endsWith(PROBE_ID) ? RESOLVED_PROBE_ID : null),
    load: (id) => (id === RESOLVED_PROBE_ID ? 'export { nowMs } from "@vindcom/admin-console-core/clock"' : null),
  }
}

function isBundleOutput(value: Rolldown.RolldownOutput | Rolldown.RolldownWatcher): value is Rolldown.RolldownOutput {
  return "output" in value
}

async function productionBundle(gate: Plugin): Promise<string> {
  const result = await build({
    configFile: false,
    root: ROOT,
    logLevel: "silent",
    mode: "production",
    plugins: [gate, probePlugin()],
    build: {
      ssr: PROBE_ID,
      write: false,
      minify: false,
      sourcemap: false,
      rolldownOptions: { output: { format: "es", codeSplitting: false } },
    },
  })
  const outputs = (Array.isArray(result) ? result : [result]).filter(isBundleOutput)
  const chunk = outputs.flatMap((output) => output.output).find((item) => item.type === "chunk")
  if (!chunk?.code) throw new Error("the probe bundle is empty")
  return chunk.code
}

async function importBundle(code: string): Promise<ProbeModule> {
  if (!scratch) throw new Error("the scratch directory was not created")
  const file = path.join(scratch.path, `probe-${crypto.randomUUID()}.mjs`)
  writeFileSync(file, code)
  return (await import(pathToFileURL(file).href)) as ProbeModule
}

describe("testClockGatePlugin config", () => {
  it("defines the gate as false for vite build in every mode", () => {
    for (const mode of ["production", "development", "test"]) {
      expect(configHook()({}, { command: "build", mode })?.define).toEqual({ [TEST_CLOCK_BUILD_DEFINE]: "false" })
    }
  })

  it("defines the gate as false for vite preview, which serves a production build", () => {
    expect(configHook()({}, { command: "serve", mode: "production", isPreview: true })?.define).toEqual({
      [TEST_CLOCK_BUILD_DEFINE]: "false",
    })
  })

  it("defines the gate as true only for the vite dev server", () => {
    expect(configHook()({}, { command: "serve", mode: "development" })?.define).toEqual({
      [TEST_CLOCK_BUILD_DEFINE]: "true",
    })
  })

  it("opens the gate for the dev server process with an own global, and never for a build or preview", () => {
    for (const mode of ["production", "development"]) {
      configHook()({}, { command: "build", mode })
      expect(Object.hasOwn(globalThis, TEST_CLOCK_BUILD_DEFINE)).toBe(false)
    }
    configHook()({}, { command: "serve", mode: "production", isPreview: true })
    expect(Object.hasOwn(globalThis, TEST_CLOCK_BUILD_DEFINE)).toBe(false)
    configHook()({}, { command: "serve", mode: "development" })
    expect(Object.getOwnPropertyDescriptor(globalThis, TEST_CLOCK_BUILD_DEFINE)?.value).toBe(true)
  })

  it("is installed in the console Vite config", () => {
    const config = readFileSync(path.join(ROOT, "vite.config.ts"), "utf8")
    expect(config).toContain('from "./scripts/vite-test-clock-gate.ts"')
    expect(config).toContain("testClockGatePlugin(),")
  })
})

describe("production build", () => {
  it(
    "folds the gate to a constant, so neither the variable nor a global can open it",
    async () => {
      const code = await productionBundle(testClockGatePlugin())
      expect(code).not.toContain(TEST_CLOCK_BUILD_DEFINE)
      expect(code).not.toContain("@vindcom/admin-console-core")
      expect(code).not.toContain(OFFSET_ENV)
      expect(code).not.toContain("readFileSync")
      process.env[OFFSET_ENV] = offsetFile
      Reflect.set(globalThis, TEST_CLOCK_BUILD_DEFINE, true)
      const probe = await importBundle(code)
      const before = Date.now()
      const value = probe.nowMs()
      expect(value).toBeGreaterThanOrEqual(before)
      expect(value).toBeLessThanOrEqual(Date.now())
    },
    BUILD_TIMEOUT_MS,
  )

  it(
    "keeps the offset path only when a build defines the gate as true, so the check above can fail",
    async () => {
      const openGate: Plugin = {
        name: "open-test-clock-gate",
        config: () => ({ define: { [TEST_CLOCK_BUILD_DEFINE]: "true" } }),
      }
      const code = await productionBundle(openGate)
      expect(code).toContain(OFFSET_ENV)
      expect(code).toContain("readFileSync")
    },
    BUILD_TIMEOUT_MS,
  )
})

describe("vite dev server", () => {
  it(
    "applies the offset file to the console's server-side clock",
    async () => {
      const server = await createServer({
        configFile: false,
        root: ROOT,
        logLevel: "silent",
        mode: "development",
        plugins: [testClockGatePlugin(), probePlugin()],
        server: { middlewareMode: true, hmr: false, ws: false },
        appType: "custom",
      })
      try {
        process.env[OFFSET_ENV] = offsetFile
        const probe = (await server.ssrLoadModule(PROBE_ID)) as ProbeModule
        const before = Date.now()
        const value = probe.nowMs()
        expect(value).toBeGreaterThanOrEqual(before + ONE_YEAR_MS)
        expect(value).toBeLessThanOrEqual(Date.now() + ONE_YEAR_MS)
      } finally {
        await server.close()
      }
    },
    BUILD_TIMEOUT_MS,
  )
})
