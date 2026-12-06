#!/usr/bin/env bun

import { existsSync } from "node:fs"
import { copyFile, mkdir, readdir, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { parseArgs } from "node:util"
import { readVersionFile, REPO_ROOT } from "@ellmgate-ai/script"
import { checkBinaryVersions, VERSIONED_BINARIES } from "./binary-versions"
import { report, run, writeChecksum } from "./run"
import { ENTERPRISE_FRAGMENT, ENTERPRISE_STAGER, type MsiEdition, msiEdition, wixFragments } from "./msi-edition"
import { tauriOverlay } from "./tauri-overlay"
import { ArtefactName, msiVersion, packageVersion, parseArchitecture, type Architecture } from "./versions"

export const DESKTOP_DIR = path.join(REPO_ROOT, "packages/desktop")
export const SIDECAR_DIR = path.join(DESKTOP_DIR, "src-tauri/sidecars")
export const MSI_SIDECARS = ["ellmgate-engine", "ellmgate-sandbox", "ellmgate-netproxy", "ellmgate-tui"] as const

export function windowsTarget(arch: Architecture): string {
  return arch === "x64" ? "x86_64-pc-windows-msvc" : "aarch64-pc-windows-msvc"
}

export function sidecarPath(name: string, target: string): string {
  return path.join(SIDECAR_DIR, `${name}-${target}.exe`)
}

export function tauriBuildArgs(overlay: string, target: string): readonly string[] {
  return [
    "run",
    "tauri",
    "build",
    "--ci",
    "--config",
    "src-tauri/tauri.prod.conf.json",
    "--config",
    overlay,
    "--bundles",
    "msi",
    "--target",
    target,
  ]
}

export function msiBundleDir(targetDir: string, target: string): string {
  return path.join(targetDir, target, "release", "bundle", "msi")
}

export function pickBuiltMsi(names: readonly string[], version: string): string {
  const matches = names.filter((name) => name.endsWith(".msi") && name.includes(`_${version}_`))
  if (matches.length !== 1) {
    throw new Error(`expected one MSI for ${version} in the Tauri bundle folder, found ${matches.length}`)
  }
  return matches[0] ?? ""
}

async function requireSidecars(target: string): Promise<void> {
  const missing = await Promise.all(
    MSI_SIDECARS.map(async (name) => {
      const file = sidecarPath(name, target)
      const info = await stat(file).catch(() => undefined)
      return info?.isFile() ? [] : [file]
    }),
  )
  const absent = missing.flat()
  if (absent.length > 0) throw new Error(`stage the sidecars before building the MSI: ${absent.join(", ")}`)
}

type EnterpriseStager = (target: string, runner: typeof run) => Promise<Readonly<Record<string, string>>>

function isEnterpriseStager(value: unknown): value is EnterpriseStager {
  return typeof value === "function"
}

export async function editionEnv(edition: MsiEdition, target: string): Promise<Readonly<Record<string, string>>> {
  if (edition === "community") return {}
  const extension: unknown = await import(ENTERPRISE_STAGER)
  const stage: unknown =
    typeof extension === "object" && extension !== null ? Reflect.get(extension, "enterpriseMsiEnv") : undefined
  if (!isEnterpriseStager(stage)) throw new Error("the Enterprise installer stager does not export enterpriseMsiEnv")
  return stage(target, run)
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      arch: { type: "string" },
      out: { type: "string" },
      "skip-version-check": { type: "boolean", default: false },
    },
    strict: true,
  })
  if (!values.out) throw new Error("usage: build-msi.ts --out DIR [--arch x64|arm64] [--skip-version-check]")
  const arch = parseArchitecture(values.arch)
  const target = windowsTarget(arch)
  const file = await readVersionFile()
  const version = packageVersion({
    file,
    stamped: process.env.ELLMGATE_VERSION,
    release: process.env.ELLMGATE_RELEASE?.trim() === "1",
  })
  const out = path.resolve(values.out)
  await mkdir(out, { recursive: true })
  await requireSidecars(target)
  if (!values["skip-version-check"]) {
    await checkBinaryVersions(
      version,
      VERSIONED_BINARIES.map((name) => ({ name, path: sidecarPath(name, target) })),
    )
  }
  const edition = msiEdition(process.env.ELLMGATE_RELEASE_EDITION, existsSync(ENTERPRISE_FRAGMENT))
  const stagedEnv = await editionEnv(edition, target)
  const overlay = path.join(out, "tauri-msi-overlay.json")
  await writeFile(overlay, `${JSON.stringify(tauriOverlay(version, wixFragments(edition)), null, 2)}\n`)
  report(`Building the ${edition} ${ArtefactName.msi(version, arch)} (MSI ProductVersion ${msiVersion(version)})`)
  await run(["bun", ...tauriBuildArgs(overlay, target)], {
    cwd: DESKTOP_DIR,
    env: { ...stagedEnv, ELLMGATE_VERSION: version },
  })
  const targetDir = process.env.CARGO_TARGET_DIR || path.join(DESKTOP_DIR, "src-tauri", "target")
  const bundleDir = msiBundleDir(targetDir, target)
  const built = pickBuiltMsi(await readdir(bundleDir), version)
  const artefact = path.join(out, ArtefactName.msi(version, arch))
  await copyFile(path.join(bundleDir, built), artefact)
  const digest = await writeChecksum(artefact)
  report(`${artefact}\nsha256 ${digest}`)
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    process.stderr.write(`build-msi: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  })
}
