import { describe, expect, it } from "bun:test"
import { Glob } from "bun"
import path from "node:path"

const ROOT = path.join(import.meta.dir, "..")
const BINDINGS = path.join("src", "bindings.ts")
const RAW_INVOKE = /["']@tauri-apps\/api\/core["']|__TAURI_INTERNALS__|__TAURI__\.core|["']plugin:[a-z-]+\|/

async function sourcesOutsideBindings(): Promise<string[]> {
  const found: string[] = []
  for (const pattern of ["src/**/*.{ts,tsx}", "ui/src/**/*.{ts,tsx}"]) {
    for await (const file of new Glob(pattern).scan({ cwd: ROOT })) {
      if (path.normalize(file) !== BINDINGS && !file.includes("node_modules")) found.push(file)
    }
  }
  return found
}

describe("Desktop IPC surface", () => {
  it("calls Tauri only through the generated commands, never a raw invoke", async () => {
    const offenders: string[] = []
    for (const file of await sourcesOutsideBindings()) {
      const text = await Bun.file(path.join(ROOT, file)).text()
      if (RAW_INVOKE.test(text)) offenders.push(file)
    }
    expect(offenders).toEqual([])
  })

  it("sends audit events as the generated tagged union, never category strings or a JSON payload", async () => {
    const audit = await Bun.file(path.join(ROOT, "src/enterprise-audit.ts")).text()
    expect(audit).toContain("commands.recordAuditEvent(event)")
    expect(audit).not.toContain("JSON.stringify")
  })
})
