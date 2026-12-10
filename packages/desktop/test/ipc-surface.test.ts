import { describe, expect, it } from "bun:test"
import { Glob } from "bun"
import { readFileSync } from "node:fs"
import path from "node:path"

const ROOT = path.join(import.meta.dir, "..")
const BINDINGS = path.join("src", "bindings.ts")
const RAW_INVOKE = /["']@tauri-apps\/api\/core["']|__TAURI_INTERNALS__|__TAURI__\.core|["']plugin:[a-z-]+\|/

function sourcesOutsideBindings(): string[] {
  return ["src/**/*.{ts,tsx}", "ui/src/**/*.{ts,tsx}"].flatMap((pattern) =>
    [...new Glob(pattern).scanSync({ cwd: ROOT })].filter(
      (file) => path.normalize(file) !== BINDINGS && !file.includes("node_modules"),
    ),
  )
}

describe("Desktop IPC surface", () => {
  it("calls Tauri only through the generated commands, never a raw invoke", () => {
    const offenders = sourcesOutsideBindings().filter((file) =>
      RAW_INVOKE.test(readFileSync(path.join(ROOT, file), "utf8")),
    )
    expect(offenders).toEqual([])
  })

  it("sends audit events as the generated tagged union, never category strings or a JSON payload", async () => {
    const audit = await Bun.file(path.join(ROOT, "src/enterprise-audit.ts")).text()
    expect(audit).toContain("commands.recordAuditEvent(event)")
    expect(audit).not.toContain("JSON.stringify")
  })
})
