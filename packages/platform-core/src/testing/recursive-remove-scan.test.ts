import { afterAll, describe, expect, it } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { findRawRecursiveRemovals, findRawRecursiveRemovalsInFiles } from "./recursive-remove-scan"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "./scratch-dir"

const roots: ScratchDir[] = []

function fixture(files: Readonly<Record<string, string>>): string {
  const root = createScratchDirSync("recursive-remove-scan")
  roots.push(root)
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root.path, path)), { recursive: true })
    writeFileSync(join(root.path, path), content)
  }
  return root.path
}

function hitsIn(files: Readonly<Record<string, string>>): string[] {
  return findRawRecursiveRemovals(fixture(files)).map((hit) => `${hit.file}:${hit.line}`)
}

afterAll(() => {
  for (const root of roots) removeScratchDirSync(root)
})

describe("findRawRecursiveRemovals: filesystem calls", () => {
  it.each([
    ["direct sync call", 'import { rmSync } from "node:fs"\nrmSync(dir, { recursive: true, force: true })\n', 2],
    ["multi-line options", "await rm(root, {\n  recursive: true,\n  force: true,\n})\n", 1],
    ["namespace property access", "await fs.rm(join(base, name), { recursive: true })\n", 1],
    ["promises property access", 'import fs from "node:fs"\nawait fs.promises.rm(dir, { recursive: true })\n', 2],
    ["rmdirSync", "fs.rmdirSync(target, { recursive: true })\n", 1],
    ["rmdir on an fsp alias", "await fsp.rmdir(dir, { recursive: true })\n", 1],
    ["nested call two parens deep", 'rm(join(tmpdir(), "x"), { recursive: true })\n', 1],
    ["options in a variable", "const O = { recursive: true }\nrmSync(d, O)\n", 2],
    ["options from a call", "rmSync(d, options())\n", 1],
    ["options spread into a literal", "rmSync(d, { ...base })\n", 1],
    ["spread arguments", "rmSync(...args)\n", 1],
    ["named import alias", 'import { rmSync as nuke } from "node:fs"\nnuke(d, { recursive: true })\n', 2],
    ["promises import alias", 'import { rm as wipe } from "node:fs/promises"\nawait wipe(d, { recursive: true })\n', 2],
    ["require destructure alias", 'const { rmSync: zap } = require("node:fs")\nzap(d, { recursive: true })\n', 2],
    ["empty path on Bun for Windows", 'rmSync("", { recursive: true, force: true })\n', 1],
    ["a property alias", "const x = fs.rmSync\nx(d, { recursive: true })\n", 2],
    ["a promises property alias", "const wipe = fs.promises.rm\nawait wipe(d, { recursive: true })\n", 2],
    ["a destructure from a namespace", "const { rmSync: zap } = fs\nzap(d, { recursive: true })\n", 2],
    ["a destructure from fs.promises", "const { rm: wipe } = fs.promises\nawait wipe(d, { recursive: true })\n", 2],
    ["a .call", "rmSync.call(null, d, { recursive: true })\n", 1],
    ["a .call on a namespace", "fs.rmSync.call(fs, d, { recursive: true })\n", 1],
    ["an .apply", "fs.rmSync.apply(fs, [d, { recursive: true }])\n", 1],
    ["an .apply with computed arguments", "fs.rmSync.apply(fs, args)\n", 1],
    ["fs-extra default import remove", 'import fse from "fs-extra"\nawait fse.remove(d)\n', 2],
    ["fs-extra namespace removeSync", 'import * as fse from "fs-extra"\nfse.removeSync(d)\n', 2],
    ["fs-extra named removeSync", 'import { removeSync } from "fs-extra"\nremoveSync(d)\n', 2],
    ["fs-extra named emptyDir", 'import { emptyDir } from "fs-extra"\nawait emptyDir(d)\n', 2],
    ["fs-extra required emptyDirSync", 'const fse = require("fs-extra")\nfse.emptyDirSync(d)\n', 2],
    ["fs-extra destructured remove", 'const { remove: wipe } = require("fs-extra")\nawait wipe(d)\n', 2],
    ["rimraf named import", 'import { rimraf } from "rimraf"\nawait rimraf(d)\n', 2],
    ["rimraf named sync import", 'import { rimrafSync } from "rimraf"\nrimrafSync(d)\n', 2],
    ["rimraf default import", 'import rimraf from "rimraf"\nawait rimraf(d)\n', 2],
    ["rimraf required .sync", 'const rimraf = require("rimraf")\nrimraf.sync(d)\n', 2],
  ])("flags %s", (_name, source, line) => {
    expect(hitsIn({ "case.ts": source })).toEqual([`case.ts:${line}`])
  })

  it.each([
    ["non-recursive removal", "await rm(file, { force: true })\n"],
    ["single-argument removal", "rmSync(file)\n"],
    ["recursive mkdir", "await mkdir(dir, { recursive: true })\n"],
    ["an unrelated alias", 'import { mkdirSync as nuke } from "node:fs"\nnuke(d, { recursive: true })\n'],
    ["a line comment", "// await fs.rm(finalPath, { recursive: true, force: true })\n"],
    ["a block comment", "/**\n * rmSync(dir, { recursive: true })\n */\n"],
    ["the helper", "removeScratchDirSync(dir)\n"],
    ["an unrelated remove method", "list.remove(item)\n"],
    ["remove imported from another module", 'import { remove } from "./store"\nremove(id)\n'],
    ["an alias of a non-removal function", "const make = fs.mkdirSync\nmake(d, { recursive: true })\n"],
    ["a non-recursive .call", "rmSync.call(null, file)\n"],
    ["a non-recursive .apply", "fs.rmSync.apply(fs, [file, { force: true }])\n"],
  ])("ignores %s", (_name, source) => {
    expect(hitsIn({ "case.ts": source })).toEqual([])
  })
})

describe("findRawRecursiveRemovals: shell commands", () => {
  it.each([
    ["a Bun shell template", "await $`rm -rf ${dir}`\n"],
    ["a Bun.$ template", "await Bun.$`rm -r ${dir}`\n"],
    ["a spawned argument array", 'Bun.spawnSync(["rm", "-rf", dir])\n'],
    ["a child_process spawn", 'spawn("rm", ["-rf", dir])\n'],
    ["an execSync string", 'execSync("rm -rf " + d)\n'],
    ["an exec template", "exec(`rm -rf ${d}`)\n"],
    ["a shell -c string", 'spawnSync("sh", ["-c", `rm -fr ${d}`])\n'],
    ["a PowerShell recursive delete", 'execFileSync("powershell", ["-Command", `Remove-Item -Recurse ${d}`])\n'],
    ["a cmd recursive delete", "execSync(`rd /s /q ${d}`)\n"],
    ["separate force and recursive flags", 'execSync("rm -f -r " + d)\n'],
    ["a recursive flag after other flags", 'Bun.spawnSync(["rm", "-v", "--force", "-R", dir])\n'],
  ])("flags %s", (_name, source) => {
    expect(hitsIn({ "case.ts": source })).toEqual(["case.ts:1"])
  })

  it.each([
    ["policy data", 'const rule = { permission: "bash", pattern: "rm -rf *", action: "deny" }\n'],
    ["a classifier argument", 'expect(classify(["rm", "-rf", "build"])).toEqual(["file_delete"])\n'],
    ["a non-recursive rm", 'execSync("rm -f " + file)\n'],
    ["several non-recursive flags", 'execSync("rm -f -v " + file)\n'],
    ["fixture strings", 'fixture({ "a.ts": "rmSync(dir, { recursive: true })\\n" })\n'],
  ])("ignores %s", (_name, source) => {
    expect(hitsIn({ "case.ts": source })).toEqual([])
  })
})

describe("findRawRecursiveRemovals: file types", () => {
  it.each(["case.mts", "case.cts", "case.jsx", "case.tsx", "case.mjs", "case.cjs", "case.js"])("scans %s", (file) => {
    expect(hitsIn({ [file]: "rmSync(dir, { recursive: true })\n" })).toEqual([`${file}:1`])
  })

  it("scans svelte script blocks and reports the original line", () => {
    const source = [
      '<script lang="ts">',
      '  import { rmSync as nuke } from "node:fs"',
      "  nuke(dir, { recursive: true })",
      "</script>",
      "<p>rmSync(dir, {recursive: true})</p>",
      '<script context="module">',
      "  rm(dir, { recursive: true })",
      "</script>",
      "",
    ].join("\n")
    expect(hitsIn({ "Page.svelte": source })).toEqual(["Page.svelte:3", "Page.svelte:7"])
  })

  it("ignores markup outside script blocks", () => {
    expect(hitsIn({ "Page.svelte": "<p>rmSync(dir, { recursive: true })</p>\n" })).toEqual([])
  })
})

describe("findRawRecursiveRemovals: traversal", () => {
  it("skips node_modules and honours explicit exclusions", () => {
    const root = fixture({
      "node_modules/pkg/index.js": "rmSync(dir, { recursive: true })\n",
      "src/allowed.ts": "rmSync(dir, { recursive: true })\n",
      "src/flagged.ts": "rmSync(dir, { recursive: true })\n",
    })
    expect(findRawRecursiveRemovals(root, { exclude: ["src/allowed.ts"] }).map((hit) => hit.file)).toEqual([
      "src/flagged.ts",
    ])
  })
})

describe("findRawRecursiveRemovalsInFiles", () => {
  it("scans only the listed code files relative to the root", () => {
    const root = fixture({
      "listed.ts": "rmSync(dir, { recursive: true })\n",
      "unlisted.ts": "rmSync(dir, { recursive: true })\n",
      "notes.md": "rmSync(dir, { recursive: true })\n",
      "nested/listed.mjs": "await $`rm -rf ${dir}`\n",
    })
    const hits = findRawRecursiveRemovalsInFiles(root, ["listed.ts", "notes.md", "nested/listed.mjs", "missing.ts"])
    expect(hits.map((hit) => `${hit.file}:${hit.line}`)).toEqual(["listed.ts:1", "nested/listed.mjs:1"])
  })
})
