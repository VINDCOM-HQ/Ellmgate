import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import fs from "node:fs/promises"
import fsSync from "node:fs"
import path from "node:path"
import { z } from "zod"
import { KeychainHelperSeam, SEAM_KEYS, readSeam, runtimeSeamsCompiled } from "./runtime-seams"
import { assertTrustedAncestors } from "./protected-path"
import { setKeychainHelperTestSeam } from "../testing/seams"
import type { ScratchDir } from "../testing/scratch-dir"
import { createTrustedChainScratchDir, removeTrustedChainScratchDir } from "../testing/trusted-chain-scratch"

const isFunction = (value: unknown): boolean => typeof value === "function"

const BuiltSeams = z.object({
  readSeam: z.custom<typeof readSeam>(isFunction),
  runtimeSeamsCompiled: z.custom<typeof runtimeSeamsCompiled>(isFunction),
})

const BuiltProtectedPath = z.object({ assertTrustedAncestors: z.custom<typeof assertTrustedAncestors>(isFunction) })

async function buildWithoutSeams(entry: string, outdir: string, external: string[] = []): Promise<string> {
  const result = await Bun.build({
    entrypoints: [path.join(import.meta.dir, entry)],
    outdir,
    target: "node",
    format: "esm",
    minify: true,
    external,
    define: { ELLMGATE_RUNTIME_SEAMS: "false" },
  })
  if (!result.success) throw new Error(result.logs.map(String).join("\n"))
  const output = result.outputs.find((artifact) => artifact.kind === "entry-point")
  if (!output) throw new Error("no entry point was built")
  return output.path
}

describe("runtime seams in an unbundled test run", () => {
  afterEach(() => setKeychainHelperTestSeam(undefined))

  it("is open because the test preload defines ELLMGATE_RUNTIME_SEAMS as true", () => {
    expect(Reflect.get(globalThis, "ELLMGATE_RUNTIME_SEAMS")).toBe(true)
    expect(runtimeSeamsCompiled()).toBe(true)
  })

  it("stays closed when the constant is undefined or anything other than true", () => {
    const saved: unknown = Reflect.get(globalThis, "ELLMGATE_RUNTIME_SEAMS")
    setKeychainHelperTestSeam({ managed: false })
    try {
      for (const value of [undefined, "true", 1, {}]) {
        if (value === undefined) Reflect.deleteProperty(globalThis, "ELLMGATE_RUNTIME_SEAMS")
        else Reflect.set(globalThis, "ELLMGATE_RUNTIME_SEAMS", value)
        expect(runtimeSeamsCompiled()).toBe(false)
        expect(readSeam(SEAM_KEYS.keychainHelper, KeychainHelperSeam)).toBeUndefined()
      }
    } finally {
      Reflect.set(globalThis, "ELLMGATE_RUNTIME_SEAMS", saved)
    }
  })

  it("reads a seam the test wrote", () => {
    setKeychainHelperTestSeam({ managed: false })
    expect(readSeam(SEAM_KEYS.keychainHelper, KeychainHelperSeam)).toEqual({ managed: false })
  })
})

describe("runtime seams in a production bundle", () => {
  let scratch: ScratchDir | undefined

  beforeEach(async () => {
    scratch = await createTrustedChainScratchDir("ellmgate-seam-bundle")
  })

  afterEach(async () => {
    setKeychainHelperTestSeam(undefined)
    await removeTrustedChainScratchDir(scratch)
    scratch = undefined
  })

  it("drops the seam reader when ELLMGATE_RUNTIME_SEAMS is defined false", async () => {
    const root = scratch?.path ?? ""
    const sourceOnly = await buildWithoutSeams("runtime-seams.ts", path.join(root, "source"), ["zod"])
    expect(await fs.readFile(sourceOnly, "utf-8")).not.toContain("Reflect.get")
    const built = await buildWithoutSeams("runtime-seams.ts", path.join(root, "bundle"))
    const seams = BuiltSeams.parse(await import(built))
    setKeychainHelperTestSeam({ managed: false, trustedOwnerUid: 501 })
    expect(seams.runtimeSeamsCompiled()).toBe(false)
    expect(seams.readSeam(SEAM_KEYS.keychainHelper, KeychainHelperSeam)).toBeUndefined()
  })

  it("accepts only root-owned folders when the seams are compiled out", async () => {
    const uid = process.getuid?.()
    if (process.platform === "win32" || uid === undefined || uid === 0) return
    const root = fsSync.realpathSync(scratch?.path ?? "")
    const built = await buildWithoutSeams("protected-path.ts", path.join(root, "out"))
    const folder = path.join(root, "bin")
    await fs.mkdir(folder, { mode: 0o755 })
    const protectedPath = BuiltProtectedPath.parse(await import(built))
    expect(() => protectedPath.assertTrustedAncestors(path.join(folder, "helper"), { trustedOwnerUid: uid })).toThrow(
      /not owned by a trusted user/,
    )
  })
})
