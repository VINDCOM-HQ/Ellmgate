import { afterEach, describe, expect, it } from "bun:test"
import { join } from "node:path"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "../../../packages/platform-core/src/testing/scratch-dir"
import { z } from "zod"
import { codeExecutable, hostArguments, VSCODE_EXTENSION_DIR } from "./dev-host"

const Manifest = z.object({ scripts: z.record(z.string(), z.string()) })
const made: ScratchDir[] = []

function scratch(prefix: string): string {
  const dir = createScratchDirSync(prefix)
  made.push(dir)
  return dir.path
}

afterEach(() => {
  for (const dir of made.splice(0)) removeScratchDirSync(dir)
})

describe("VS Code Extension Development Host start-up", () => {
  it("starts the host through the shared launcher so the extension's .env reaches it and its engine", async () => {
    const manifest = Manifest.parse(await Bun.file(join(VSCODE_EXTENSION_DIR, "package.json")).json())
    expect(manifest.scripts["dev:host"]).toBe("bun run script/dev-host.ts")
    const launcher = await Bun.file(join(import.meta.dir, "dev-host.ts")).text()
    expect(launcher).toContain('from "../../../scripts/dev-launch"')
    expect(launcher).toContain("launchWithPackageEnv(VSCODE_EXTENSION_DIR")
  })

  it("opens a new window on this extension and passes the rest of the command line through", () => {
    expect(hostArguments("/repo/sdks/vscode", [])).toEqual([
      "--new-window",
      "--extensionDevelopmentPath=/repo/sdks/vscode",
    ])
    expect(hostArguments("/repo/sdks/vscode", ["/work/project"])).toEqual([
      "--new-window",
      "--extensionDevelopmentPath=/repo/sdks/vscode",
      "/work/project",
    ])
  })

  it("names the missing code command instead of failing inside the spawn", () => {
    const empty = scratch("dev-host-path-")
    expect(() => codeExecutable(empty)).toThrow("VS Code command line (code) was not found")
    expect(() => codeExecutable(undefined)).toThrow("VS Code command line (code) was not found")
  })
})
