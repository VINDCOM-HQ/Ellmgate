import { afterEach, describe, expect, it } from "bun:test"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { mkdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { enterprisePackRoots, loadPack, loadPacks, PACK_FILE } from "./pack"
import { ControlCase } from "./schema"

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..", "..")
const CORE_PACK = resolve(import.meta.dir, "..", "..")
const roots: ScratchDir[] = []

function scratchPath(prefix: string): string {
  const dir = createScratchDirSync(prefix)
  roots.push(dir)
  return dir.path
}

function scratch(): string {
  const root = scratchPath("control-conformance")
  return root
}

function write(path: string, value: unknown): void {
  mkdirSync(join(path, ".."), { recursive: true })
  writeFileSync(path, JSON.stringify(value))
}

const MINIMAL_CASE = {
  id: "scratch.case.one",
  title: "t",
  control: "c",
  proves: ["x.c"],
  enforcedBy: "gateway",
  covers: ["packages/gateway/**"],
  request: { messages: [{ role: "user", content: "hi" }] },
  cells: { "*": { status: [200] } },
}

function scratchPack(root: string, dir: string, id: string, cases: readonly unknown[]): void {
  write(join(root, dir, PACK_FILE), { id, edition: "community", cases: "cases", controls: "controls", cells: [] })
  cases.forEach((spec, index) => write(join(root, dir, "cases", `c${index}.case.json`), spec))
}

afterEach(() => {
  for (const root of roots.splice(0)) removeScratchDirSync(root)
})

describe("pack discovery", () => {
  it("finds packs only under editions.json entries below the enterprise root", () => {
    const root = scratch()
    write(join(root, "editions.json"), {
      enterpriseRoot: "addons",
      enterprise: [{ path: "addons/with-pack" }, { path: "addons/without-pack" }, { path: "packages/outside" }],
    })
    scratchPack(root, "addons/with-pack", "ee", [])
    scratchPack(root, "packages/outside", "outside", [])
    expect(enterprisePackRoots(root)).toEqual([join(root, "addons/with-pack")])
  })

  it("finds nothing when editions.json is absent, as in a Community tree without ee", () => {
    expect(enterprisePackRoots(scratch())).toEqual([])
  })

  it("rejects duplicate case ids across packs", () => {
    const root = scratch()
    write(join(root, "editions.json"), { enterpriseRoot: "addons", enterprise: [{ path: "addons/extra" }] })
    scratchPack(root, "core", "core", [MINIMAL_CASE])
    scratchPack(root, "addons/extra", "extra", [MINIMAL_CASE])
    expect(() => loadPacks(root, join(root, "core"))).toThrow("is used by")
  })

  it("rejects a gateway manifest outside the repository", () => {
    const root = scratch()
    write(join(root, "core", PACK_FILE), {
      id: "core",
      edition: "community",
      cases: "cases",
      controls: "controls",
      cells: [
        {
          id: "x",
          description: "d",
          gateway: { manifest: "../../../elsewhere/Cargo.toml", bin: "gw" },
          licence: "community",
          entitlement: false,
          sources: ["packages/gateway/**"],
          engine: { manifest: "../e/Cargo.toml", bin: "engine" },
        },
      ],
    })
    expect(() => loadPack(root, join(root, "core"))).toThrow("escapes the repository")
  })

  it("reports which case file is invalid", () => {
    const root = scratch()
    scratchPack(root, "core", "core", [{ ...MINIMAL_CASE, cells: {} }])
    expect(() => loadPack(root, join(root, "core"))).toThrow("invalid control case core/cases/c0.case.json")
  })
})

describe("the Community pack in this repository", () => {
  const pack = loadPack(REPO_ROOT, CORE_PACK)

  it("declares the community cell on the Community gateway", () => {
    expect(pack.cells.map((cell) => cell.id)).toEqual(["community"])
    expect(pack.cells[0]?.gateway.bin).toBe("ellmgate-gateway")
  })

  it("gives every case a deterministic expectation, and a live one on chat surfaces, that covers every cell", () => {
    expect(pack.cases.length).toBeGreaterThan(0)
    for (const spec of pack.cases) {
      for (const surface of spec.surfaces) {
        expect(ControlCase.expectationFor(spec, "deterministic", "community", surface)).not.toBeNull()
        if (spec.request !== undefined && ControlCase.isChatSurface(surface))
          expect(ControlCase.expectationFor(spec, "live", "community", surface)).not.toBeNull()
      }
      expect(spec.cells["*"]).toBeDefined()
    }
  })

  it("keeps secret-shaped values out of case files", () => {
    for (const spec of pack.cases)
      expect(JSON.stringify(spec)).not.toMatch(/AKIA[A-Z2-7]{16}|ghp_[A-Za-z0-9]{36}|sk-(proj|ant)-/)
  })
})
