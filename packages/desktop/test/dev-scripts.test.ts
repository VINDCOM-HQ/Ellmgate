import { describe, expect, it } from "bun:test"
import { join } from "node:path"
import { z } from "zod"

const Manifest = z.object({ scripts: z.record(z.string(), z.string()) })
const TauriConfig = z.object({ build: z.object({ beforeDevCommand: z.string() }) })

async function json<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  return schema.parse(await Bun.file(path).json())
}

const DESKTOP = join(import.meta.dir, "..")
const ROOT = join(DESKTOP, "..", "..")

describe("Desktop dev start-up", () => {
  it("stages the sidecars before Tauri starts waiting for the Vite server", async () => {
    const desktop = await json(join(DESKTOP, "package.json"), Manifest)
    expect(desktop.scripts.predev).toBeUndefined()
    expect(desktop.scripts.dev).toBe("vite")
    expect(desktop.scripts["stage-sidecars"]).toBe("bun ./scripts/stage-dev-sidecars.ts")
    expect(desktop.scripts["dev:app"]).toBe("bun run stage-sidecars && tauri dev")
  })

  it("keeps Tauri's beforeDevCommand to the Vite server alone", async () => {
    const config = await json(join(DESKTOP, "src-tauri", "tauri.conf.json"), TauriConfig)
    expect(config.build.beforeDevCommand).toBe("bun run dev")
  })

  it("starts the Desktop from the repository root through dev:app", async () => {
    const root = await json(join(ROOT, "package.json"), Manifest)
    expect(root.scripts["dev:desktop"]).toBe("bun --cwd packages/desktop run dev:app")
  })
})
