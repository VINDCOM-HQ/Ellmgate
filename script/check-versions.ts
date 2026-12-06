#!/usr/bin/env bun

import { readdir } from "node:fs/promises"
import path from "node:path"
import { readManifestList, readVersionFile, REPO_ROOT } from "@ellmgate-ai/script"

export const UNRELEASED = "0.0.0"
export const RETIRED_VERSIONS = ["1.1.53"] as const
export const VERSION_CRATE_DIR = "packages/product-version-rs"
export const DESKTOP_TAURI_CONFIG = "packages/desktop/src-tauri/tauri.conf.json"
export const DESKTOP_TAURI_VERSION = "../package.json"
export const SKIPPED_DIRS: ReadonlySet<string> = new Set([
  ".claude",
  ".git",
  ".output",
  ".svelte-kit",
  ".turbo",
  ".venv",
  ".vscode-test",
  "__pycache__",
  "build",
  "coverage",
  "dist",
  "node_modules",
  "target",
])

const REPORTING_PATTERNS: readonly RegExp[] = [/CARGO_PKG_VERSION/, /(?:option_)?env!\(\s*"ELLMGATE_VERSION"\s*\)/]

export type PackageManifest = {
  readonly path: string
  readonly version: unknown
  readonly private: unknown
}

export type WorkspaceLockEntry = {
  readonly path: string
  readonly version: string | undefined
}

export type CargoManifest = {
  readonly path: string
  readonly text: string
}

export type RustSource = {
  readonly path: string
  readonly text: string
}

export type VersionInputs = {
  readonly product: string
  readonly released: ReadonlySet<string>
  readonly packages: readonly PackageManifest[]
  readonly missingReleased: readonly string[]
  readonly lock: readonly WorkspaceLockEntry[]
  readonly cargo: readonly CargoManifest[]
  readonly rust: readonly RustSource[]
  readonly tauriVersion: unknown
}

export function packageProblems(
  product: string,
  released: ReadonlySet<string>,
  manifest: PackageManifest,
): readonly string[] {
  const listed = released.has(manifest.path)
  const expected = listed ? product : UNRELEASED
  const version = manifest.version
  const wrongVersion =
    version === expected ? [] : [`${manifest.path}: version is ${JSON.stringify(version)}, expected "${expected}"`]
  const notPrivate =
    listed || manifest.private === true ? [] : [`${manifest.path}: a package that is not released must be private`]
  return [...wrongVersion, ...notPrivate]
}

export function lockProblems(
  packages: readonly PackageManifest[],
  lock: readonly WorkspaceLockEntry[],
): readonly string[] {
  const byPath = new Map(packages.map((manifest) => [manifest.path.replace(/\/package\.json$/, ""), manifest]))
  return lock.flatMap((entry) => {
    const manifest = byPath.get(entry.path)
    if (!manifest || entry.version === manifest.version) return []
    return [`bun.lock: workspace ${entry.path} records ${entry.version ?? "no version"}; run bun install`]
  })
}

function tableBody(text: string, table: string): string | undefined {
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex((line) => line.trim() === `[${table}]`)
  if (start === -1) return undefined
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => /^\s*\[/.test(line))
  return (end === -1 ? rest : rest.slice(0, end)).join("\n")
}

function tomlValue(body: string, key: string): string | undefined {
  const match = body.match(new RegExp(`^\\s*${key.replace(".", "\\.")}\\s*=\\s*(.+?)\\s*$`, "m"))
  return match?.[1]
}

function tableProblems(file: CargoManifest, table: string, body: string): readonly string[] {
  const version = tomlValue(body, "version")
  const publish = tomlValue(body, "publish")
  const inheritsVersion = tomlValue(body, "version.workspace") === "true"
  const inheritsPublish = tomlValue(body, "publish.workspace") === "true"
  const versionOk = inheritsVersion || version === `"${UNRELEASED}"`
  const publishOk = inheritsPublish || publish === "false"
  return [
    ...(versionOk ? [] : [`${file.path}: [${table}] version is ${version ?? "missing"}, expected "${UNRELEASED}"`]),
    ...(publishOk ? [] : [`${file.path}: [${table}] must set publish = false`]),
  ]
}

export function cargoProblems(file: CargoManifest): readonly string[] {
  return ["package", "workspace.package"].flatMap((table) => {
    const body = tableBody(file.text, table)
    return body === undefined ? [] : tableProblems(file, table, body)
  })
}

export function rustProblems(source: RustSource): readonly string[] {
  if (source.path.startsWith(`${VERSION_CRATE_DIR}/`)) return []
  return REPORTING_PATTERNS.filter((pattern) => pattern.test(source.text)).map(
    (pattern) => `${source.path}: reports a version with ${pattern.source}; use ellmgate_product_version::current()`,
  )
}

export function retiredProblems(packages: readonly PackageManifest[]): readonly string[] {
  return packages.flatMap((manifest) =>
    RETIRED_VERSIONS.some((retired) => manifest.version === retired)
      ? [`${manifest.path}: carries the retired version ${String(manifest.version)}`]
      : [],
  )
}

export function versionProblems(inputs: VersionInputs): readonly string[] {
  return [
    ...inputs.missingReleased.map((relative) => `release/manifests.json lists ${relative}, which does not exist`),
    ...inputs.packages.flatMap((manifest) => packageProblems(inputs.product, inputs.released, manifest)),
    ...retiredProblems(inputs.packages),
    ...lockProblems(inputs.packages, inputs.lock),
    ...inputs.cargo.flatMap(cargoProblems),
    ...inputs.rust.flatMap(rustProblems),
    ...(inputs.tauriVersion === DESKTOP_TAURI_VERSION
      ? []
      : [`${DESKTOP_TAURI_CONFIG}: version must be "${DESKTOP_TAURI_VERSION}" so Desktop takes the product version`]),
  ]
}

export function workspaceLockEntries(lockText: string): readonly WorkspaceLockEntry[] {
  const pattern = /"(?<path>[^"\n]+)": \{\n\s+"name": "[^"\n]+",(?:\n\s+"version": "(?<version>[^"\n]+)",)?/g
  return Array.from(lockText.matchAll(pattern)).flatMap((match) => {
    const entryPath = match.groups?.path
    return entryPath ? [{ path: entryPath, version: match.groups?.version }] : []
  })
}

async function walk(root: string, relative = ""): Promise<string[]> {
  const entries = await readdir(path.join(root, relative), { withFileTypes: true })
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const child = relative ? `${relative}/${entry.name}` : entry.name
      if (entry.isDirectory()) return SKIPPED_DIRS.has(entry.name) ? [] : walk(root, child)
      return entry.isFile() ? [child] : []
    }),
  )
  return nested.flat()
}

async function workspaceManifestPaths(root: string): Promise<string[]> {
  const rootManifest: { workspaces?: unknown } = await Bun.file(path.join(root, "package.json")).json()
  const patterns = Array.isArray(rootManifest.workspaces) ? rootManifest.workspaces.map(String) : []
  const found = await Promise.all(
    patterns.map((pattern) => Array.fromAsync(new Bun.Glob(`${pattern}/package.json`).scan({ cwd: root }))),
  )
  return found.flat().map((relative) => relative.replaceAll("\\", "/"))
}

async function readPackage(root: string, relative: string): Promise<PackageManifest> {
  const manifest: { version?: unknown; private?: unknown } = await Bun.file(path.join(root, relative)).json()
  return { path: relative, version: manifest.version, private: manifest.private }
}

async function existing(root: string, paths: readonly string[]): Promise<{ present: string[]; missing: string[] }> {
  const checks = await Promise.all(
    paths.map(async (relative) => ({ relative, exists: await Bun.file(path.join(root, relative)).exists() })),
  )
  const missing = checks.filter((check) => !check.exists).map((check) => check.relative)
  return { present: checks.filter((check) => check.exists).map((check) => check.relative), missing }
}

const READ_BATCH_SIZE = 64

async function readText(root: string, relative: string) {
  return { path: relative, text: await Bun.file(path.join(root, relative)).text() }
}

export async function readTexts(root: string, files: readonly string[]) {
  const batches = Array.from({ length: Math.ceil(files.length / READ_BATCH_SIZE) }, (_, index) =>
    files.slice(index * READ_BATCH_SIZE, (index + 1) * READ_BATCH_SIZE),
  )
  return batches.reduce<Promise<readonly { path: string; text: string }[]>>(
    async (done, batch) => [...(await done), ...(await Promise.all(batch.map((relative) => readText(root, relative))))],
    Promise.resolve([]),
  )
}

export async function collectInputs(root: string = REPO_ROOT): Promise<VersionInputs> {
  const file = await readVersionFile(root)
  const listed = (await readManifestList(root)).manifests.map((entry) => entry.path)
  const released = new Set(listed)
  const { present, missing } = await existing(root, listed)
  const manifestPaths = Array.from(new Set([...(await workspaceManifestPaths(root)), ...present])).sort()
  const files = await walk(root)
  const tauri: { version?: unknown } = await Bun.file(path.join(root, DESKTOP_TAURI_CONFIG))
    .json()
    .catch(() => ({ version: DESKTOP_TAURI_VERSION }))
  return {
    product: file.product,
    released,
    packages: await Promise.all(manifestPaths.map((relative) => readPackage(root, relative))),
    missingReleased: missing,
    lock: workspaceLockEntries(await Bun.file(path.join(root, "bun.lock")).text()),
    cargo: await readTexts(
      root,
      files.filter((relative) => relative.endsWith("/Cargo.toml") || relative === "Cargo.toml"),
    ),
    rust: await readTexts(
      root,
      files.filter((relative) => relative.endsWith(".rs")),
    ),
    tauriVersion: tauri.version,
  }
}

async function main(): Promise<void> {
  const inputs = await collectInputs()
  const problems = versionProblems(inputs)
  if (problems.length > 0) {
    process.stderr.write(
      `check-versions found ${problems.length} problem(s):\n${problems.map((line) => `- ${line}`).join("\n")}\n`,
    )
    process.exit(1)
  }
  const summary = [
    `product ${inputs.product}`,
    `${inputs.packages.length} package manifests`,
    `${inputs.cargo.length} Cargo manifests`,
    `${inputs.rust.length} Rust sources`,
  ]
  process.stdout.write(`check-versions: ok (${summary.join(", ")})\n`)
}

if (import.meta.main) await main()
