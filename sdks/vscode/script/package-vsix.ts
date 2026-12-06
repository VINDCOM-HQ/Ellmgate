#!/usr/bin/env bun
import { mkdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { ExtensionManifest, ReleaseFile, releaseVersion, vsixFileName, vsixProblems } from "./vsix"

const EXTENSION_ROOT = path.resolve(import.meta.dir, "..")
const VERSION_FILE = path.resolve(EXTENSION_ROOT, "../../release/version.json")
const USAGE = "usage: bun run package:vsix [--out <file.vsix>]"

export function outputPath(args: readonly string[], version: string): string {
  if (args.length === 0) return path.join(EXTENSION_ROOT, "out", vsixFileName(version))
  if (args.length === 2 && args[0] === "--out" && args[1]?.endsWith(".vsix")) return path.resolve(args[1])
  throw new Error(USAGE)
}

async function packageVsix(out: string): Promise<void> {
  mkdirSync(path.dirname(out), { recursive: true })
  const vsce = Bun.spawn(["bun", "x", "vsce", "package", "--no-dependencies", "--out", out], {
    cwd: EXTENSION_ROOT,
    stdout: "inherit",
    stderr: "inherit",
  })
  const code = await vsce.exited
  if (code !== 0) throw new Error(`vsce package exited with ${code}`)
}

async function main(): Promise<void> {
  const product = ReleaseFile.parse(JSON.parse(readFileSync(VERSION_FILE, "utf8"))).product
  const manifest = ExtensionManifest.parse(JSON.parse(readFileSync(path.join(EXTENSION_ROOT, "package.json"), "utf8")))
  const version = releaseVersion({ product, packageVersion: manifest.version, stamped: process.env.ELLMGATE_VERSION })
  const out = outputPath(process.argv.slice(2), version)
  await packageVsix(out)
  const problems = vsixProblems(Buffer.from(await Bun.file(out).arrayBuffer()), version)
  if (problems.length > 0) throw new Error(`${out} is not a releasable VSIX:\n${problems.join("\n")}`)
  process.stdout.write(`${out}\nversion ${version}, no binaries\n`)
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  })
}
