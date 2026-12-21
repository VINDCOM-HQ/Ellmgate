import { describe, expect, it } from "bun:test"
import { join } from "node:path"
import { z } from "zod"
import { requestedProfile } from "./predev"

const Manifest = z.object({ scripts: z.record(z.string(), z.string()) })
const TUI = join(import.meta.dir, "..")
const ROOT = join(TUI, "..", "..")

async function scripts(path: string): Promise<Record<string, string>> {
  return Manifest.parse(await Bun.file(path).json()).scripts
}

describe("TUI dev start-up order", () => {
  it("builds the engine and sidecars before cargo builds and launches the terminal client", async () => {
    const tui = await scripts(join(TUI, "package.json"))
    expect(tui.predev).toBe("bun run scripts/predev.ts")
    expect(tui.dev).toBe("bun ../../scripts/dev-launch.ts sh scripts/tui-edition.sh run --")
    expect(tui["dev:community"]).toBe("bun run scripts/predev.ts && bun ../../scripts/dev-launch.ts cargo run -p ellmgate-tui --")
    expect(tui["dev:signed"]).toBe("bun run scripts/predev.ts && bun ../../scripts/dev-launch.ts sh scripts/dev-signed.sh")
  })

  it("places release sidecars before a release build of the terminal client", async () => {
    const tui = await scripts(join(TUI, "package.json"))
    expect(tui.prebuild).toBe("bun run scripts/predev.ts --release")
    expect(tui["build:community"]).toStartWith("bun run scripts/predev.ts --release && ")
  })

  it("starts from the repository root through the TUI package's dev script", async () => {
    const root = await scripts(join(ROOT, "package.json"))
    expect(root.dev).toBe("bun run dev:tui-rs")
    expect(root["dev:tui-rs"]).toBe("bun run --cwd packages/ellmgate-tui dev")
  })

  it("serves the engine on its own with the TUI package's .env, from the root too", async () => {
    const tui = await scripts(join(TUI, "package.json"))
    const root = await scripts(join(ROOT, "package.json"))
    expect(tui["serve:agent"]).toBe(
      "bun ../../scripts/dev-launch.ts cargo run --manifest-path ../ellmgate-engine/Cargo.toml -p ellmgate-engine -- serve --hostname 127.0.0.1 --port 4096",
    )
    expect(root["serve:agent"]).toBe("bun run --cwd packages/ellmgate-tui serve:agent")
  })

  it("chooses the profile from the command line", () => {
    expect(requestedProfile([])).toBe("debug")
    expect(requestedProfile(["--release"])).toBe("release")
  })
})
