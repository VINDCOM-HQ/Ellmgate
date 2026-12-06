import { afterEach, describe, expect, it } from "bun:test"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { ControlCase } from "../case/schema"
import { changeEngineFile, clearEngineFiles, engineFileFailures, setPath } from "../runner/engine-files"
import { helpersFor, stageHelpers, verifiedHelper } from "./helpers"
import { checkNeed, type NeedDeps, unmetNeed } from "./sandbox-needs"

const dirs: ScratchDir[] = []

function scratch(): string {
  const dir = createScratchDirSync("cc-sandbox-lane")
  dirs.push(dir)
  return dir.path
}

afterEach(() => {
  for (const dir of dirs.splice(0)) removeScratchDirSync(dir)
})

function deps(overrides: Partial<NeedDeps>): NeedDeps {
  return {
    platform: "win32",
    which: () => null,
    run: () => ({ ok: true, output: "" }),
    exists: () => true,
    helper: "C:\\state\\builds\\ellmgate-sandbox-default\\ellmgate-sandbox.exe",
    machineLane: () => ({ available: true }),
    ...overrides,
  }
}

describe("engine helpers", () => {
  it("stages the Windows sandbox helper only on Windows and the egress proxy everywhere", () => {
    expect(helpersFor("win32").map((helper) => helper.bin)).toEqual(["ellmgate-sandbox", "ellmgate-netproxy"])
    expect(helpersFor("linux").map((helper) => helper.bin)).toEqual(["ellmgate-netproxy"])
  })

  it("copies each verified helper beside the engine and refuses to stage one that was never built", () => {
    const state = scratch()
    const dir = join(state, "bin", "engine-x")
    expect(() => stageHelpers(state, dir, "linux")).toThrow(/ellmgate-netproxy has not been built/)
    const built = verifiedHelper(state, "ellmgate-netproxy", "linux")
    mkdirSync(join(built, ".."), { recursive: true })
    writeFileSync(built, "netproxy")
    stageHelpers(state, dir, "linux")
    expect(readFileSync(join(dir, "ellmgate-netproxy"), "utf8")).toBe("netproxy")
  })
})

describe("sandbox needs", () => {
  it("finds the Windows adapter in the helper built for the run", () => {
    expect(checkNeed("sandbox", deps({}))).toEqual({ available: true })
    expect(checkNeed("sandbox", deps({ exists: () => false }))).toEqual({
      available: false,
      reason: "the Windows sandbox helper ellmgate-sandbox.exe was not built for this run",
    })
  })

  it("needs the installed firewall component for a proxied Windows sandbox, and nothing extra elsewhere", () => {
    const calls: string[][] = []
    const missing = checkNeed(
      "sandbox-loopback-filter",
      deps({
        run: (argv) => {
          calls.push([...argv])
          return { ok: false, output: "ready: no" }
        },
      }),
    )
    expect(missing.available).toBe(false)
    expect(calls).toEqual([["C:\\state\\builds\\ellmgate-sandbox-default\\ellmgate-sandbox.exe", "firewall-status"]])
    expect(missing.available ? "" : missing.reason).toContain("install-firewall")
    expect(checkNeed("sandbox-loopback-filter", deps({ platform: "linux" }))).toEqual({ available: true })
  })

  it("uses bwrap on Linux only when it is installed and can make a sandbox on this host", () => {
    expect(checkNeed("sandbox", deps({ platform: "linux" }))).toEqual({
      available: false,
      reason: "bwrap is not installed, so the engine has no Linux sandbox adapter",
    })
    const refused = checkNeed(
      "sandbox",
      deps({
        platform: "linux",
        which: () => "/usr/bin/bwrap",
        run: () => ({ ok: false, output: "bwrap: No permissions to creating new namespace\nmore" }),
      }),
    )
    expect(refused).toEqual({
      available: false,
      reason: "bwrap cannot create a sandbox on this host: bwrap: No permissions to creating new namespace",
    })
    expect(checkNeed("sandbox", deps({ platform: "linux", which: () => "/usr/bin/bwrap" }))).toEqual({
      available: true,
    })
    expect(checkNeed("sandbox", deps({ platform: "darwin", exists: () => false })).available).toBe(false)
  })

  it("reports the first unmet need and nothing when every need is met", () => {
    const check = (need: ControlCase.Need) =>
      need === "sandbox" ? { available: true as const } : { available: false as const, reason: "no filter" }
    expect(unmetNeed([], check)).toBeNull()
    expect(unmetNeed(["sandbox"], check)).toBeNull()
    expect(unmetNeed(["sandbox", "sandbox-loopback-filter"], check)).toBe("no filter")
  })
})

describe("engine profile files", () => {
  function profile(): { readonly workspace: string; readonly root: string } {
    const root = scratch()
    mkdirSync(join(root, "workspace"))
    return { root, workspace: join(root, "workspace") }
  }

  it("clears the checked files before the turn and checks what the turn left behind", () => {
    const { root, workspace } = profile()
    writeFileSync(join(root, "left-by-another-case.txt"), "old")
    const checks = [
      { path: "left-by-another-case.txt", exists: false },
      { path: "workspace/written.txt", exists: true, includes: "conformance" },
    ]
    clearEngineFiles(checks, workspace)
    expect(existsSync(join(root, "left-by-another-case.txt"))).toBe(false)
    expect(engineFileFailures(checks, workspace, (text) => text)).toEqual([
      "the engine profile file workspace/written.txt does not exist after the turn",
    ])
    writeFileSync(join(workspace, "written.txt"), "conformance\r\n")
    writeFileSync(join(root, "left-by-another-case.txt"), "new")
    expect(engineFileFailures(checks, workspace, (text) => text)).toEqual([
      "the engine profile file left-by-another-case.txt exists after the turn",
    ])
  })

  it("sets JSON fields without touching the rest and refuses paths that are not there", () => {
    const document = { _version: 1, _state: { entries: [{ scope: "user" }], updatedAt: 5 }, _sig: "abc" }
    expect(setPath(document, ["_state", "entries"], [])).toEqual({
      _version: 1,
      _state: { entries: [], updatedAt: 5 },
      _sig: "abc",
    })
    expect(setPath(document, ["_state", "entries", "0", "scope"], "hostname")).toEqual({
      _version: 1,
      _state: { entries: [{ scope: "hostname" }], updatedAt: 5 },
      _sig: "abc",
    })
    expect(document._state.entries[0]?.scope).toBe("user")
    expect(() => setPath(document, ["missing", "field"], 1)).toThrow(/no field missing/)
    expect(() => setPath(document, ["_state", "entries", "4", "scope"], 1)).toThrow(/no item 4/)
  })

  it("tampers with or removes a profile file for an engine file step", () => {
    const { root, workspace } = profile()
    mkdirSync(join(root, "managed"))
    const state = join(root, "managed", ".sandbox-state.json")
    writeFileSync(state, JSON.stringify({ _state: { entries: [{ scope: "user" }] }, _sig: "abc" }))
    const tamper = ControlCase.EngineFileStep.parse({
      engineFile: "managed/.sandbox-state.json",
      jsonSet: [{ path: "_state.entries", value: [] }],
      reason: "drop the sandbox entries without re-signing them",
    })
    expect(changeEngineFile(tamper, workspace)).toEqual([])
    expect(JSON.parse(readFileSync(state, "utf8"))).toEqual({ _state: { entries: [] }, _sig: "abc" })
    const remove = ControlCase.EngineFileStep.parse({
      engineFile: "managed/.sandbox-state.json",
      remove: true,
      reason: "remove the signed sandbox state",
    })
    expect(changeEngineFile(remove, workspace)).toEqual([])
    expect(existsSync(state)).toBe(false)
    expect(changeEngineFile(remove, workspace)).toEqual([
      "engine file managed/.sandbox-state.json does not exist to remove",
    ])
  })
})

describe("sandbox case schema", () => {
  const base = {
    id: "community.engine-sandbox.example",
    title: "t",
    control: "c",
    proves: ["engine.sandbox.mode-strict"],
    enforcedBy: "engine",
    surfaces: ["engine"],
    covers: ["packages/ellmgate-engine/**"],
    request: { messages: [{ role: "user", content: "hi" }] },
    cells: { "*": { engineFiles: [{ path: "workspace/x.txt", exists: true }] } },
  }

  it("scopes a known gap to the platforms it names", () => {
    const spec = ControlCase.Schema.parse({ ...base, knownGap: "Windows only gap", knownGapPlatforms: ["win32"] })
    expect(ControlCase.knownGapOn(spec, "win32")).toBe("Windows only gap")
    expect(ControlCase.knownGapOn(spec, "linux")).toBeUndefined()
    expect(ControlCase.knownGapOn(ControlCase.Schema.parse({ ...base, knownGap: "everywhere" }), "linux")).toBe(
      "everywhere",
    )
    expect(ControlCase.Schema.safeParse({ ...base, knownGapPlatforms: ["win32"] }).success).toBe(false)
  })

  it("keeps sandbox needs and profile file checks on the engine surface alone", () => {
    expect(ControlCase.Schema.parse({ ...base, needs: ["sandbox"] }).needs).toEqual(["sandbox"])
    expect(ControlCase.Schema.safeParse({ ...base, needs: ["sandbox"], surfaces: ["engine", "webui"] }).success).toBe(
      false,
    )
    expect(ControlCase.Schema.safeParse({ ...base, surfaces: ["webui"] }).success).toBe(false)
  })

  it("refuses an engine file step that both removes and changes the file, or changes it without a reason", () => {
    expect(
      ControlCase.EngineFileStep.safeParse({
        engineFile: "managed/a.json",
        remove: true,
        jsonSet: [{ path: "a", value: 1 }],
        reason: "a long enough reason",
      }).success,
    ).toBe(false)
    expect(ControlCase.EngineFileStep.safeParse({ engineFile: "managed/a.json", remove: true }).success).toBe(false)
    expect(ControlCase.EngineFileStep.safeParse({ engineFile: "managed/a.json", includes: ["x"] }).success).toBe(true)
  })
})

describe("staged engine copies", () => {
  it("removes an old staged engine folder and its flat files, and an old flat copy, without a recursive removal", async () => {
    const { removeStagedCopy } = await import("./launch")
    const bin = scratch()
    const folder = join(bin, "engine-ellmgate-engine-community-1")
    mkdirSync(folder)
    writeFileSync(join(folder, "ellmgate-engine-community-1.exe"), "engine")
    writeFileSync(join(folder, "ellmgate-sandbox.exe"), "helper")
    writeFileSync(join(bin, "ellmgate-engine-community-0.exe"), "old")
    removeStagedCopy(folder)
    removeStagedCopy(join(bin, "ellmgate-engine-community-0.exe"))
    removeStagedCopy(join(bin, "missing"))
    expect(existsSync(folder)).toBe(false)
    expect(existsSync(join(bin, "ellmgate-engine-community-0.exe"))).toBe(false)
  })
})
