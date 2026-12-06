import { afterEach, describe, expect, it } from "bun:test"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { z } from "zod"
import { SPAWN_HELPER_FILES, spawnBypasses, spawnHiddenSync, startHiddenDetached } from "./hidden-spawn"
import { childEnv } from "./processes"

const PACKAGE_ROOT = resolve(import.meta.dir, "..", "..")

const dirs: ScratchDir[] = []

function scratch(): string {
  const dir = createScratchDirSync("cc-hidden-spawn")
  dirs.push(dir)
  return dir.path
}

afterEach(() => {
  for (const dir of dirs.splice(0)) removeScratchDirSync(dir)
})

const ConsoleReport = z.object({ tag: z.string(), pid: z.number(), list: z.array(z.number()) })

const CONSOLE_PROBE = [
  'import { dlopen, FFIType, ptr } from "bun:ffi"',
  'const kernel = dlopen("kernel32.dll", { GetConsoleProcessList: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.u32 } })',
  "const buffer = new Uint32Array(64)",
  "const count = kernel.symbols.GetConsoleProcessList(ptr(buffer), 64)",
  "const tag = process.argv[2] ?? 'child'",
  "console.log(JSON.stringify({ tag, pid: process.pid, list: [...buffer.slice(0, count)] }))",
  "if (tag === 'child') {",
  "  const grandchild = Bun[['sp', 'awn'].join('')]([process.execPath, '--no-env-file', import.meta.path, 'grandchild'], { stdout: 'inherit', stderr: 'inherit' })",
  "  await grandchild.exited",
  "}",
  "",
].join("\n")

function reports(text: string): readonly z.infer<typeof ConsoleReport>[] {
  return text
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => ConsoleReport.parse(JSON.parse(line)))
}

async function waitForReports(path: string, count: number): Promise<readonly z.infer<typeof ConsoleReport>[]> {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    const found = existsSync(path) ? reports(readFileSync(path, "utf8")) : []
    if (found.length >= count) return found
    await Bun.sleep(200)
  }
  return existsSync(path) ? reports(readFileSync(path, "utf8")) : []
}

describe("hidden spawn helper", () => {
  it("is the only place the harness starts a child process", () => {
    expect(spawnBypasses(PACKAGE_ROOT, SPAWN_HELPER_FILES)).toEqual([])
  })

  it("flags a direct spawn, a shell template and a child_process import outside the helper", () => {
    const root = scratch()
    const direct = ["Bun", "spawn"].join(".")
    writeFileSync(join(root, "direct.ts"), `const child = ${direct}(["docker", "ps"])\n`)
    writeFileSync(join(root, "shell.ts"), `const listing = await ${["Bun", "$"].join(".")}\`ls\`\n`)
    const childProcess = ["child", "process"].join("_")
    const spawnImport = 'import { spawn } from "node:' + childProcess + '"'
    writeFileSync(join(root, "node.ts"), `\n${spawnImport}\n`)
    writeFileSync(join(root, "clean.ts"), "export const value = 1\n")
    expect([...spawnBypasses(root, [])].sort()).toEqual(["direct.ts:1", "node.ts:2", "shell.ts:1"])
    expect(spawnBypasses(root, ["direct.ts", "shell.ts", "node.ts"])).toEqual([])
  })

  it("returns a synchronous child's output and exit code", () => {
    const result = spawnHiddenSync([
      process.execPath,
      "--no-env-file",
      "-e",
      "console.log('out'); console.error('err'); process.exit(3)",
    ])
    expect(result).toEqual({ code: 3, stdout: "out\n", stderr: "err\n" })
  })

  it.skipIf(process.platform !== "win32")("runs a synchronous child in its own windowless console", () => {
    const root = scratch()
    const probe = join(root, "probe.ts")
    writeFileSync(probe, CONSOLE_PROBE)
    const result = spawnHiddenSync([process.execPath, "--no-env-file", probe, "sync"], { cwd: root })
    const [report] = reports(result.stdout)
    expect(report?.tag).toBe("sync")
    expect(report?.list).toEqual([report?.pid ?? -1])
  })

  it.skipIf(process.platform !== "win32")(
    "gives a detached service its own windowless console that its children share, with output in the log",
    async () => {
      const root = scratch()
      const probe = join(root, "probe.ts")
      const logFile = join(root, "service.log")
      writeFileSync(probe, CONSOLE_PROBE)
      const pid = startHiddenDetached({
        argv: [process.execPath, "--no-env-file", probe, "child"],
        cwd: root,
        env: childEnv({}),
        logFile,
      })
      const found = await waitForReports(logFile, 2)
      const child = found.find((report) => report.tag === "child")
      const grandchild = found.find((report) => report.tag === "grandchild")
      expect(pid).toBe(child?.pid ?? -1)
      expect(child?.list).toEqual([child?.pid ?? -1])
      expect([...(grandchild?.list ?? [])].sort()).toEqual([child?.pid ?? -1, grandchild?.pid ?? -1].sort())
    },
  )

  it.skipIf(process.platform === "win32")("writes a detached service's output to its log", async () => {
    const root = scratch()
    const logFile = join(root, "service.log")
    startHiddenDetached({
      argv: [
        process.execPath,
        "--no-env-file",
        "-e",
        "console.log(JSON.stringify({ tag: 'child', pid: process.pid, list: [] }))",
      ],
      cwd: root,
      env: childEnv({}),
      logFile,
    })
    const found = await waitForReports(logFile, 1)
    expect(found.map((report) => report.tag)).toEqual(["child"])
  })
})
