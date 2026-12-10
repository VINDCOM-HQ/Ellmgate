#!/usr/bin/env bun

import { existsSync } from "node:fs"
import { mkdir, readdir, readFile } from "node:fs/promises"
import path from "node:path"
import { parseArgs } from "node:util"
import { readVersionFile, REPO_ROOT } from "@ellmgate-ai/script"
import { checkBinaryVersions } from "./binary-versions"
import { ENTERPRISE_FRAGMENT, ENTERPRISE_VALIDATOR, type MsiEdition, msiEdition } from "./msi-edition"
import { report, run } from "./run"
import { msiVersion, packageVersion } from "./versions"

export const REQUIRED_FILES = [
  "Ellmgate.exe",
  "ellmgate-engine.exe",
  "ellmgate-tui.exe",
  "ellmgate-netproxy.exe",
  "ellmgate-sandbox.exe",
] as const

export const ORDERED_INSTALL = [
  "InstallInitialize",
  "EllmgateStopEngines",
  "RemoveExistingProducts",
  "EllmgateVerifyLogsBefore",
  "CreateFolders",
  "EllmgateResetLogs",
  "EllmgateRestrictLogs",
  "EllmgateVerifyLogsAfter",
  "EllmgateVerifyMachineDataAcl",
  "EllmgateLockSquattedLogs",
  "EllmgateVerifyOwnersBefore",
  "InstallFiles",
  "EllmgateRestrictFolder",
  "EllmgateVerifyOwnersAfter",
  "EllmgateInstallFirewall",
  "EllmgateInstallAccounts",
  "InstallFinalize",
] as const

export const ORDERED_UNINSTALL = [
  "InstallInitialize",
  "EllmgateRemoveAccounts",
  "EllmgateRemoveFirewall",
  "RemoveFiles",
  "InstallFinalize",
] as const

export const MACHINE_DATA_DIRECTORY = "EllmgateMachineDataDir"
export const MACHINE_DATA_SDDL = "O:BAG:SYD:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;BU)"
const LOCAL_MACHINE = 2
const SERVICES_KEY = String.raw`system\currentcontrolset\services` + "\\"

const ONLY_DETECT = 0x2
const INCLUDE_MAXIMUM = 0x200
const DEFERRED = 0x400
const NO_IMPERSONATE = 0x800

export type MsiInspection = {
  readonly properties: Readonly<Record<string, string>>
  readonly sequence: readonly { readonly action: string; readonly condition: string; readonly sequence: number }[]
  readonly customActions: readonly {
    readonly action: string
    readonly type: number
    readonly source: string
    readonly target: string
  }[]
  readonly upgrades: readonly {
    readonly upgradeCode: string
    readonly versionMin: string
    readonly versionMax: string
    readonly attributes: number
  }[]
  readonly registry: readonly {
    readonly root: number
    readonly key: string
    readonly name: string
    readonly value: string
  }[]
  readonly lockPermissions: readonly {
    readonly lockObject: string
    readonly table: string
    readonly sddl: string
    readonly condition: string
  }[]
  readonly files: readonly string[]
  readonly services?: readonly {
    readonly name: string
    readonly serviceType: number
    readonly startType: number
    readonly startName: string
  }[]
  readonly serviceControls?: readonly {
    readonly name: string
    readonly event: number
  }[]
  readonly serviceConfigs?: readonly {
    readonly name: string
    readonly event: number
    readonly configType: number
    readonly argument: string
  }[]
}

export type MsiExpectation = {
  readonly productName: string
  readonly productVersion: string
  readonly upgradeCode: string
  readonly manufacturer: string
  readonly homepage: string
}

export function propertyProblems(inspection: MsiInspection, expected: MsiExpectation): readonly string[] {
  const want: readonly (readonly [string, string])[] = [
    ["ALLUSERS", "1"],
    ["ProductName", expected.productName],
    ["ProductVersion", expected.productVersion],
    ["UpgradeCode", `{${expected.upgradeCode}}`],
    ["Manufacturer", expected.manufacturer],
    ["ARPURLINFOABOUT", expected.homepage],
  ]
  return want.flatMap(([name, value]) => {
    const actual = inspection.properties[name]
    return actual?.toUpperCase() === value.toUpperCase()
      ? []
      : [`${name} is ${JSON.stringify(actual)}, expected ${value}`]
  })
}

function fileProblems(inspection: MsiInspection): readonly string[] {
  const names = new Set(inspection.files.map((file) => file.toLowerCase()))
  const missing = REQUIRED_FILES.filter((file) => !names.has(file.toLowerCase())).map(
    (file) => `${file} is not in the MSI`,
  )
  const schema = inspection.files.filter((file) => /schema/i.test(file)).map((file) => `${file} must not ship`)
  return [...missing, ...schema]
}

function orderProblems(inspection: MsiInspection, order: readonly string[]): readonly string[] {
  const position = new Map(inspection.sequence.map((row) => [row.action, row.sequence]))
  const missing = order.filter((action) => !position.has(action)).map((action) => `${action} is not sequenced`)
  if (missing.length > 0) return missing
  return order.slice(1).flatMap((action, index) => {
    const previous = order[index] ?? ""
    return (position.get(previous) ?? 0) < (position.get(action) ?? 0) ? [] : [`${previous} must run before ${action}`]
  })
}

function actionProblems(inspection: MsiInspection): readonly string[] {
  return inspection.customActions
    .filter((action) => action.action.startsWith("Ellmgate"))
    .flatMap((action) => {
      const elevated = (action.type & (DEFERRED | NO_IMPERSONATE)) === (DEFERRED | NO_IMPERSONATE)
      const quiet = action.source === "WixCA" && action.target === "WixQuietExec64"
      return elevated && quiet ? [] : [`${action.action} must be a deferred, elevated quiet exec action`]
    })
}

function upgradeProblems(inspection: MsiInspection, expected: MsiExpectation): readonly string[] {
  const code = `{${expected.upgradeCode}}`.toUpperCase()
  const rows = inspection.upgrades.filter((row) => row.upgradeCode.toUpperCase() === code)
  const replaces = rows.some(
    (row) =>
      (row.attributes & ONLY_DETECT) === 0 &&
      row.versionMax === expected.productVersion &&
      (row.attributes & INCLUDE_MAXIMUM) !== 0,
  )
  const refusesNewer = rows.some(
    (row) => (row.attributes & ONLY_DETECT) !== 0 && row.versionMin === expected.productVersion,
  )
  return [
    ...(replaces ? [] : ["the MSI must replace every earlier and equal version of its upgrade code"]),
    ...(refusesNewer ? [] : ["the MSI must refuse to downgrade a newer version of its upgrade code"]),
  ]
}

export function serviceRegistryProblems(inspection: MsiInspection): readonly string[] {
  const registry = inspection.registry
    .filter((row) => row.root === LOCAL_MACHINE && row.key.toLowerCase().startsWith(SERVICES_KEY))
    .map((row) => `the Community MSI must not register anything under HKLM\\${row.key}`)
  const services = (inspection.services ?? []).map(
    (row) => `the Community MSI must not install the ${row.name} service`,
  )
  return [...registry, ...services]
}

export function machineDataProblems(inspection: MsiInspection): readonly string[] {
  const rows = inspection.lockPermissions.filter(
    (row) => row.table === "CreateFolder" && row.lockObject === MACHINE_DATA_DIRECTORY,
  )
  const exact = rows.length === 1 && rows[0]?.sddl === MACHINE_DATA_SDDL && rows[0]?.condition === ""
  return exact ? [] : [`the machine data folder must be created with exactly the access list ${MACHINE_DATA_SDDL}`]
}

export type EditionCheck = (inspection: MsiInspection) => readonly string[]

export function msiProblems(
  inspection: MsiInspection,
  expected: MsiExpectation,
  editionCheck: EditionCheck = serviceRegistryProblems,
): readonly string[] {
  return [
    ...propertyProblems(inspection, expected),
    ...fileProblems(inspection),
    ...orderProblems(inspection, ORDERED_INSTALL),
    ...orderProblems(inspection, ORDERED_UNINSTALL),
    ...actionProblems(inspection),
    ...upgradeProblems(inspection, expected),
    ...machineDataProblems(inspection),
    ...editionCheck(inspection),
  ]
}

function isEditionCheck(value: unknown): value is EditionCheck {
  return typeof value === "function"
}

export async function editionCheck(edition: MsiEdition): Promise<EditionCheck> {
  if (edition === "community") return serviceRegistryProblems
  const extension: unknown = await import(ENTERPRISE_VALIDATOR)
  const check: unknown =
    typeof extension === "object" && extension !== null ? Reflect.get(extension, "enterpriseMsiProblems") : undefined
  if (!isEditionCheck(check))
    throw new Error("the Enterprise installer validator does not export enterpriseMsiProblems")
  return check
}

async function findFile(root: string, name: string): Promise<string | undefined> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true })
  const match = entries.find((entry) => entry.isFile() && entry.name.toLowerCase() === name.toLowerCase())
  return match ? path.join(match.parentPath, match.name) : undefined
}

async function inspect(msi: string, out: string): Promise<MsiInspection> {
  const json = path.join(out, "inspection.json")
  const script = path.join(REPO_ROOT, "packaging/windows/inspect-msi.ps1")
  const child = Bun.spawn(["pwsh", "-NoProfile", "-NonInteractive", "-File", script, "-Msi", msi], {
    stdout: Bun.file(json),
    stderr: "inherit",
  })
  if ((await child.exited) !== 0) throw new Error("inspect-msi.ps1 failed")
  return JSON.parse(await readFile(json, "utf8"))
}

export async function requireEmptyDirectory(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true })
  const entries = await readdir(directory)
  if (entries.length > 0) throw new Error(`--out ${directory} must be a new or empty directory`)
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { msi: { type: "string" }, out: { type: "string" } },
    strict: true,
  })
  if (!values.msi || !values.out) throw new Error("usage: validate-msi.ts --msi FILE --out DIR")
  const msi = path.resolve(values.msi)
  const out = path.resolve(values.out)
  await requireEmptyDirectory(out)
  const version = packageVersion({
    file: await readVersionFile(),
    stamped: process.env.ELLMGATE_VERSION,
    release: false,
  })
  const tauriConfig = async (name: string) =>
    JSON.parse(await readFile(path.join(REPO_ROOT, "packages/desktop/src-tauri", name), "utf8"))
  const base = await tauriConfig("tauri.conf.json")
  const prod = await tauriConfig("tauri.prod.conf.json")
  const expected = {
    productName: prod.productName,
    productVersion: msiVersion(version),
    upgradeCode: prod.bundle.windows.wix.upgradeCode,
    manufacturer: prod.bundle.publisher ?? base.bundle.publisher,
    homepage: prod.bundle.homepage ?? base.bundle.homepage,
  }
  const edition = msiEdition(process.env.ELLMGATE_RELEASE_EDITION, existsSync(ENTERPRISE_FRAGMENT))
  const problems = msiProblems(await inspect(msi, out), expected, await editionCheck(edition))
  if (problems.length > 0) throw new Error(`the MSI is not valid:\n${problems.join("\n")}`)
  report(
    `MSI tables valid: ${edition} edition, per machine, Manufacturer ${expected.manufacturer}, ProductVersion ${expected.productVersion}, UpgradeCode ${expected.upgradeCode}, machine data folder protected`,
  )
  const image = path.join(out, "admin-image")
  await run(["msiexec", "/a", msi, "/qn", `TARGETDIR=${image}`, "/l*v", path.join(out, "admin-extract.log")], {
    cwd: out,
  })
  const located = await Promise.all(REQUIRED_FILES.map(async (name) => ({ name, path: await findFile(image, name) })))
  const absent = located.filter((entry) => !entry.path).map((entry) => entry.name)
  if (absent.length > 0) throw new Error(`administrative extraction is missing ${absent.join(", ")}`)
  report(`Administrative extraction holds ${REQUIRED_FILES.join(", ")}`)
  const versioned = located.filter((entry) => entry.name !== "Ellmgate.exe")
  await checkBinaryVersions(
    version,
    versioned.map((entry) => ({ name: entry.name, path: entry.path ?? "" })),
  )
  report(`${versioned.map((entry) => entry.name).join(", ")} report ${version}`)
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    process.stderr.write(`validate-msi: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  })
}
