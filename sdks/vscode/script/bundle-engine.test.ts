import { describe, expect, it } from "bun:test"
import { join } from "node:path"
import { z } from "zod"
import { hostTarget } from "../../../scripts/dev-sidecars"
import { vscodeTargetTriple } from "./bundle-engine"

const Manifest = z.object({ scripts: z.record(z.string(), z.string()) })

describe("VS Code dev start-up order", () => {
  it("bundles the engine, proxy and terminal client before the watch build starts", async () => {
    const manifest = Manifest.parse(await Bun.file(join(import.meta.dir, "..", "package.json")).json())
    expect(manifest.scripts.dev).toBe("bun run bundle-engine && bun run watch")
    expect(manifest.scripts["bundle-engine"]).toBe("bun run script/bundle-engine.ts")
  })

  it("bundles for the host unless a VS Code target is named", () => {
    expect(vscodeTargetTriple(undefined)).toBe(hostTarget())
    expect(vscodeTargetTriple(" ")).toBe(hostTarget())
    expect(vscodeTargetTriple("linux-arm64")).toBe("aarch64-unknown-linux-gnu")
    expect(() => vscodeTargetTriple("win32-arm64")).toThrow("Unsupported VS Code target")
  })
})
