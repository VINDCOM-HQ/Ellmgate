import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { CompromisedPasswordList } from "./compromised-password-list"
import { createScratchDir, removeScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { join } from "node:path"
import { existsSync, mkdirSync, writeFileSync } from "node:fs"

describe("CompromisedPasswordList sorted-hash asset", () => {
  test("finds every encoded password and nothing else", () => {
    const list = CompromisedPasswordList.fromBytes(
      CompromisedPasswordList.encode(["kangaroo-island-2026", "wombatwombat1", "Sunshine!2024"]),
    )
    expect(list.has("kangaroo-island-2026")).toBe(true)
    expect(list.has("wombatwombat1")).toBe(true)
    expect(list.has("Sunshine!2024")).toBe(true)
    expect(list.has("violet kettle harbour 47")).toBe(false)
    expect(list.size).toBe(3)
  })

  test("normalises with NFC: a decomposed accent matches, a full-width form does not", () => {
    const list = CompromisedPasswordList.fromBytes(
      CompromisedPasswordList.encode(["caf\u00e9sunrise2024", "outbacksunrise"]),
    )
    expect(list.has("cafe\u0301-sunrise-2024")).toBe(true)
    expect(list.has("ｏｕｔｂａｃｋsunrise")).toBe(false)
  })

  test("matches case and punctuation variants through the shared normalisation", () => {
    const list = CompromisedPasswordList.fromBytes(CompromisedPasswordList.encode(["sunshine2024"]))
    expect(list.has("SUNSHINE-2024")).toBe(true)
  })

  test("encodes entries sorted and de-duplicated so lookups can binary search", () => {
    const bytes = CompromisedPasswordList.encode(["b-password-123", "a-password-123", "A-PASSWORD-123"])
    expect(bytes.length).toBe(2 * CompromisedPasswordList.ENTRY_BYTES)
    const first = Buffer.from(bytes.subarray(0, CompromisedPasswordList.ENTRY_BYTES))
    const second = Buffer.from(bytes.subarray(CompromisedPasswordList.ENTRY_BYTES))
    expect(Buffer.compare(first, second)).toBe(-1)
  })

  test("REGRESSION: a symbol-only entry normalises to nothing and never matches an emoji or symbol password", () => {
    const bytes = CompromisedPasswordList.encode(["!@#$%^&*()_+", "kangaroo-island-2026"])
    expect(bytes.length).toBe(CompromisedPasswordList.ENTRY_BYTES)
    const list = CompromisedPasswordList.fromBytes(bytes)
    expect(list.has("🦘🐨🦉🐍🦈🐊🌏🔥⛵🎯🧭🪃")).toBe(false)
    expect(list.has("!@#$%^&*()_+")).toBe(false)
    expect(list.has("kangaroo-island-2026")).toBe(true)
  })

  test("REGRESSION: a password with no letters or digits misses even a list holding the empty-string entry", () => {
    const emptyEntry = new Uint8Array(
      createHash("sha256").update("").digest().subarray(0, CompromisedPasswordList.ENTRY_BYTES),
    )
    expect(CompromisedPasswordList.fromBytes(emptyEntry).has("🦘🐨🦉🐍🦈🐊🌏🔥⛵🎯🧭🪃")).toBe(false)
  })

  test("an empty asset matches nothing", () => {
    const list = CompromisedPasswordList.fromBytes(new Uint8Array())
    expect(list.has("anything-at-all")).toBe(false)
  })

  test("a truncated asset is refused rather than misread", () => {
    expect(() => CompromisedPasswordList.fromBytes(new Uint8Array(CompromisedPasswordList.ENTRY_BYTES + 3))).toThrow()
  })

  test("loading a missing asset yields no list, so the built-in fallback stays in force", async () => {
    expect(await CompromisedPasswordList.load("/nonexistent/ellmgate/compromised.bin")).toBeNull()
  })

  test("loads an asset from disk", async () => {
    const dir = await createScratchDir("ellmgate-compromised-list")
    try {
      const path = join(dir.path, "list.bin")
      writeFileSync(path, CompromisedPasswordList.encode(["outback-sunrise-77"]))
      expect((await CompromisedPasswordList.load(path))?.has("outback-sunrise-77")).toBe(true)
    } finally {
      await removeScratchDir(dir)
    }
  })

  test("locates the asset in the nearest ancestor that ships it", async () => {
    const dir = await createScratchDir("ellmgate-compromised-locate")
    try {
      const nested = join(dir.path, "build", "server", "chunks")
      const assetPath = join(dir.path, CompromisedPasswordList.ASSET_RELATIVE_PATH)
      mkdirSync(nested, { recursive: true })
      mkdirSync(join(dir.path, "assets"), { recursive: true })
      writeFileSync(assetPath, CompromisedPasswordList.encode(["outback-sunrise-77"]))
      expect(CompromisedPasswordList.locateAsset([nested])).toBe(assetPath)
    } finally {
      await removeScratchDir(dir)
    }
  })

  test("locating finds nothing when no ancestor ships the asset", async () => {
    const dir = await createScratchDir("ellmgate-compromised-locate")
    try {
      expect(CompromisedPasswordList.locateAsset([dir.path])).toBeNull()
    } finally {
      await removeScratchDir(dir)
    }
  })

  test("the default path resolves to the bundled asset in this package", async () => {
    const previous = process.env.COMPROMISED_PASSWORD_LIST_PATH
    delete process.env.COMPROMISED_PASSWORD_LIST_PATH
    try {
      const path = CompromisedPasswordList.defaultAssetPath()
      expect(existsSync(path)).toBe(true)
      expect(((await CompromisedPasswordList.load(path))?.size ?? 0) > 10_000).toBe(true)
    } finally {
      if (previous !== undefined) process.env.COMPROMISED_PASSWORD_LIST_PATH = previous
    }
  })

  test("COMPROMISED_PASSWORD_LIST_PATH overrides the default", () => {
    const previous = process.env.COMPROMISED_PASSWORD_LIST_PATH
    process.env.COMPROMISED_PASSWORD_LIST_PATH = "/srv/ellmgate/custom-list.bin"
    try {
      expect(CompromisedPasswordList.defaultAssetPath()).toBe("/srv/ellmgate/custom-list.bin")
    } finally {
      if (previous === undefined) delete process.env.COMPROMISED_PASSWORD_LIST_PATH
      else process.env.COMPROMISED_PASSWORD_LIST_PATH = previous
    }
  })
})

type LogCall = { readonly level: string; readonly message: string; readonly context: Record<string, unknown> }

function recordingLog(): { readonly calls: LogCall[]; readonly log: CompromisedPasswordList.LoaderLog } {
  const calls: LogCall[] = []
  const at =
    (level: string) =>
    (message: string, context: Record<string, unknown>): void => {
      calls.push({ level, message, context })
    }
  return { calls, log: { info: at("info"), warn: at("warn"), error: at("error") } }
}

function deferred<T>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void } {
  let settle: (value: T) => void = () => {}
  const promise = new Promise<T>((resolve) => {
    settle = resolve
  })
  return { promise, resolve: (value) => settle(value) }
}

describe("CompromisedPasswordList.cachedLoader", () => {
  test("a missing asset warns once with a structured event and falls back to no list", async () => {
    const { calls, log } = recordingLog()
    const loader = CompromisedPasswordList.cachedLoader({ resolvePath: () => "/nonexistent/ellmgate/list.bin", log })
    expect(await loader.get()).toBeNull()
    expect(await loader.get()).toBeNull()
    expect(calls).toHaveLength(1)
    expect(calls[0]?.level).toBe("warn")
    expect(calls[0]?.context.event).toBe("password_screen.list_missing")
  })

  test("a present asset loads once and logs its entry count", async () => {
    const dir = await createScratchDir("ellmgate-compromised-loader")
    try {
      const path = join(dir.path, "list.bin")
      writeFileSync(path, CompromisedPasswordList.encode(["outback-sunrise-77", "harbour-bridge-1"]))
      const { calls, log } = recordingLog()
      const loader = CompromisedPasswordList.cachedLoader({ resolvePath: () => path, log })
      expect((await loader.get())?.has("outback-sunrise-77")).toBe(true)
      expect((await loader.get())?.size).toBe(2)
      expect(calls).toEqual([
        {
          level: "info",
          message: "Compromised password list loaded",
          context: { event: "password_screen.list_loaded", entries: 2 },
        },
      ])
    } finally {
      await removeScratchDir(dir)
    }
  })

  test("a corrupt asset logs an error once and falls back to no list", async () => {
    const dir = await createScratchDir("ellmgate-compromised-loader")
    try {
      const path = join(dir.path, "list.bin")
      writeFileSync(path, new Uint8Array(CompromisedPasswordList.ENTRY_BYTES + 1))
      const { calls, log } = recordingLog()
      const loader = CompromisedPasswordList.cachedLoader({ resolvePath: () => path, log })
      expect(await loader.get()).toBeNull()
      expect(await loader.get()).toBeNull()
      expect(calls.map((call) => [call.level, call.context.event])).toEqual([
        ["error", "password_screen.list_unreadable"],
      ])
    } finally {
      await removeScratchDir(dir)
    }
  })

  test("reads the asset asynchronously exactly once and every caller waits on the in-flight read", async () => {
    const pending = deferred<Uint8Array>()
    const reads: string[] = []
    const { log } = recordingLog()
    const loader = CompromisedPasswordList.cachedLoader({
      resolvePath: () => "/srv/ellmgate/list.bin",
      log,
      read: (path) => {
        reads.push(path)
        return pending.promise
      },
    })
    loader.preload()
    const first = loader.get()
    const second = loader.get()
    const settled: string[] = []
    void first.then(() => settled.push("first"))
    await Promise.resolve()
    expect(settled).toEqual([])
    pending.resolve(CompromisedPasswordList.encode(["outback-sunrise-77"]))
    expect((await first)?.has("outback-sunrise-77")).toBe(true)
    expect((await second)?.has("outback-sunrise-77")).toBe(true)
    expect(reads).toEqual(["/srv/ellmgate/list.bin"])
  })

  test("preload starts the read without anyone asking for the list", async () => {
    const reads: string[] = []
    const { log } = recordingLog()
    const loader = CompromisedPasswordList.cachedLoader({
      resolvePath: () => "/srv/ellmgate/list.bin",
      log,
      read: async (path) => {
        reads.push(path)
        return CompromisedPasswordList.encode(["outback-sunrise-77"])
      },
    })
    loader.preload()
    expect(reads).toEqual(["/srv/ellmgate/list.bin"])
    expect((await loader.get())?.size).toBe(1)
    expect(reads).toHaveLength(1)
  })
})
