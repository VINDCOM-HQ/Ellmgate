#!/usr/bin/env bun

import { createHash } from "node:crypto"
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { parseArgs } from "node:util"
import { readVersionFile, REPO_ROOT } from "@ellmgate-ai/script"
import { checkBinaryVersions } from "./binary-versions"
import {
  BASE_DEB_SCRIPTS,
  BASE_RPM_REQUIRES,
  BASE_RPM_SCRIPTS,
  basePayload,
  debControl,
  debFields,
  desktopPayload,
  DIRECTORY_MODE,
  LINUX_PACKAGES,
  machineUnitNames,
  metainfoRelease,
  PACKAGES,
  payloadFor,
  renderMetainfo,
  renderScript,
  rpmSpec,
  type BaseBinaries,
  type DebField,
  type DebScriptFile,
  type LinuxPackage,
  type MachineService,
  type MetainfoRelease,
  type PackageIdentity,
  type PayloadFile,
  type RpmScriptFile,
} from "./linux-layout"
import { report, run, writeChecksum } from "./run"
import {
  ArtefactName,
  debArchitecture,
  debVersion,
  packageVersion,
  parseArchitecture,
  rpmArchitecture,
  rpmVersion,
  type Architecture,
} from "./versions"

const LINUX_DIR = path.join(REPO_ROOT, "packaging/linux")
const FORMATS = ["deb", "rpm"] as const
export type Format = (typeof FORMATS)[number]

export type BuildUnit = {
  readonly identity: PackageIdentity
  readonly formats: readonly Format[]
  readonly payload: readonly PayloadFile[]
  readonly debScripts: readonly DebScriptFile[]
  readonly rpmScripts: readonly RpmScriptFile[]
  readonly debFields: (debVersion: string) => readonly DebField[]
  readonly rpmRequires: readonly string[]
  readonly machineUnits: readonly string[]
}

export type BuildRequest = {
  readonly version: string
  readonly arch: Architecture
  readonly out: string
  readonly formats: readonly Format[]
  readonly units: readonly BuildUnit[]
  readonly buildTime: Date
}

type BuildContext = {
  readonly version: string
  readonly release: MetainfoRelease
  readonly arch: Architecture
  readonly out: string
  readonly work: string
}

function parseList<T extends string>(value: string | undefined, allowed: readonly T[], label: string): readonly T[] {
  const requested = (value ?? allowed.join(",")).split(",").map((entry) => entry.trim())
  const unknown = requested.filter((entry) => !allowed.some((known) => known === entry))
  if (unknown.length > 0) throw new Error(`${label} must be ${allowed.join(" and/or ")}, not ${unknown.join(", ")}`)
  return allowed.filter((known) => requested.includes(known))
}

export function parseFormats(value: string | undefined): readonly Format[] {
  return parseList(value, FORMATS, "formats")
}

export function parsePackages(value: string | undefined): readonly LinuxPackage[] {
  return parseList(value, LINUX_PACKAGES, "packages")
}

export function checkFormats(units: readonly BuildUnit[], formats: readonly Format[]): void {
  for (const unit of units) {
    const refused = formats.filter((format) => !unit.formats.includes(format))
    if (refused.length > 0) {
      throw new Error(
        `${unit.identity.name} is packaged as ${unit.formats.join(" and ")} only, not ${refused.join(", ")}`,
      )
    }
  }
}

async function stageFile(file: PayloadFile, destination: string, release: MetainfoRelease): Promise<void> {
  if (!file.stampRelease) return copyFile(file.source, destination)
  return writeFile(destination, renderMetainfo(await readFile(file.source, "utf8"), release))
}

async function stagePayload(root: string, payload: readonly PayloadFile[], release: MetainfoRelease): Promise<number> {
  const sizes = await Promise.all(
    payload.map(async (file) => {
      const destination = path.join(root, file.target)
      await mkdir(path.dirname(destination), { recursive: true })
      await stageFile(file, destination, release)
      await chmod(destination, file.mode)
      return (await stat(destination)).size
    }),
  )
  return sizes.reduce((total, size) => total + size, 0)
}

export async function pinDirectoryModes(root: string): Promise<void> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true })
  const directories = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(entry.parentPath, entry.name))
  await Promise.all([root, ...directories].map((directory) => chmod(directory, DIRECTORY_MODE)))
}

async function renderedScript(file: string, machineUnits: readonly string[]): Promise<string> {
  const stop = await readFile(path.join(LINUX_DIR, "stop-engines.sh"), "utf8")
  const services = await readFile(path.join(LINUX_DIR, "machine-services.sh"), "utf8")
  return renderScript(await readFile(path.join(LINUX_DIR, file), "utf8"), stop, services, machineUnits)
}

async function md5sums(root: string, payload: readonly PayloadFile[]): Promise<string> {
  const lines = await Promise.all(
    payload.map(async (file) => {
      const bytes = await readFile(path.join(root, file.target))
      return `${createHash("md5").update(bytes).digest("hex")}  ${file.target.slice(1)}`
    }),
  )
  return `${lines.join("\n")}\n`
}

async function buildDeb(context: BuildContext, unit: BuildUnit): Promise<string> {
  const name = unit.identity.name
  const root = path.join(context.work, `deb-${name}`)
  const payload = payloadFor(unit.payload, "deb")
  const bytes = await stagePayload(root, payload, context.release)
  const control = path.join(root, "DEBIAN")
  await mkdir(control, { recursive: true })
  await Promise.all(
    unit.debScripts.map(async ([script, file]) =>
      writeFile(path.join(control, script), await renderedScript(file, unit.machineUnits), { mode: 0o755 }),
    ),
  )
  const version = debVersion(context.version)
  await writeFile(
    path.join(control, "control"),
    debControl({
      identity: unit.identity,
      version,
      architecture: debArchitecture(context.arch),
      installedSizeKiB: Math.ceil(bytes / 1024),
      fields: unit.debFields(version),
    }),
  )
  await writeFile(path.join(control, "md5sums"), await md5sums(root, payload))
  await pinDirectoryModes(root)
  const artefact = path.join(context.out, ArtefactName.deb(name, context.version, context.arch))
  await run(["dpkg-deb", "--root-owner-group", "-Zxz", "--build", root, artefact], { cwd: context.work })
  return artefact
}

async function buildRpm(context: BuildContext, unit: BuildUnit): Promise<string> {
  const name = unit.identity.name
  const root = path.join(context.work, `rpm-stage-${name}`)
  const top = path.join(context.work, "rpmbuild")
  await stagePayload(root, payloadFor(unit.payload, "rpm"), context.release)
  await pinDirectoryModes(root)
  const scriptlets = await Promise.all(
    unit.rpmScripts.map(
      async ([scriptlet, file]) => [scriptlet, await renderedScript(file, unit.machineUnits)] as const,
    ),
  )
  const { version, release } = rpmVersion(context.version)
  const arch = rpmArchitecture(context.arch)
  const specFile = path.join(context.work, `${name}.spec`)
  await writeFile(
    specFile,
    rpmSpec({
      identity: unit.identity,
      version,
      release,
      architecture: arch,
      requires: unit.rpmRequires,
      payload: unit.payload,
      scriptlets,
    }),
  )
  await run(
    ["rpmbuild", "-bb", "--target", arch, "--define", `_topdir ${top}`, "--define", `ellmgate_stage ${root}`, specFile],
    { cwd: context.work },
  )
  const built = path.join(top, "RPMS", arch, `${name}-${version}-${release}.${arch}.rpm`)
  const artefact = path.join(context.out, ArtefactName.rpm(name, context.version, context.arch))
  await copyFile(built, artefact)
  return artefact
}

export async function buildPackages(request: BuildRequest): Promise<void> {
  checkFormats(request.units, request.formats)
  await mkdir(request.out, { recursive: true })
  const work = await mkdtemp(path.join(tmpdir(), "ellmgate-linux-"))
  const context: BuildContext = {
    version: request.version,
    release: metainfoRelease(request.version, request.buildTime),
    arch: request.arch,
    out: request.out,
    work,
  }
  try {
    for (const unit of request.units) {
      for (const format of request.formats) {
        const artefact = format === "deb" ? await buildDeb(context, unit) : await buildRpm(context, unit)
        const digest = await writeChecksum(artefact)
        report(`${artefact}\nsha256 ${digest}`)
      }
    }
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

export function buildTime(sourceDateEpoch: string | undefined, now: Date): Date {
  const epoch = sourceDateEpoch?.trim()
  if (!epoch) return now
  if (!/^\d+$/.test(epoch)) throw new Error("SOURCE_DATE_EPOCH must be whole seconds since 1970")
  return new Date(Number(epoch) * 1000)
}

export function requiredPath(value: string | undefined, flag: string): string {
  if (!value) throw new Error(`--${flag} is required`)
  return path.resolve(value)
}

export async function machineServicesIn(directory: string | undefined): Promise<readonly MachineService[]> {
  if (!directory) return []
  const root = path.resolve(directory)
  const entries = await readdir(root, { withFileTypes: true })
  const units = entries
    .filter((entry) => entry.isFile() && entry.name.startsWith("ellmgate-") && entry.name.endsWith(".service"))
    .map((entry) => entry.name)
    .sort()
  return Promise.all(
    units.map(async (unit) => {
      const name = unit.slice(0, -".service".length)
      const binary = path.join(root, name)
      const found = await stat(binary).catch(() => undefined)
      if (!found?.isFile()) throw new Error(`machine service unit ${unit} has no ${name} binary beside it`)
      return { name, binary, unit: path.join(root, unit) }
    }),
  )
}

export type BinaryPaths = {
  readonly desktop?: string
  readonly engine?: string
  readonly tui?: string
  readonly netproxy?: string
  readonly logdir?: string
  readonly "selinux-module"?: string
}

export function baseBinaries(paths: BinaryPaths, machineServices: readonly MachineService[] = []): BaseBinaries {
  return {
    machineServices,
    engine: requiredPath(paths.engine, "engine"),
    tui: requiredPath(paths.tui, "tui"),
    netproxy: requiredPath(paths.netproxy, "netproxy"),
    logdir: requiredPath(paths.logdir, "logdir"),
    selinuxModule: requiredPath(paths["selinux-module"], "selinux-module"),
  }
}

export function packageUnit(
  linuxPackage: LinuxPackage,
  paths: BinaryPaths,
  repoRoot: string,
  machineServices: readonly MachineService[] = [],
): BuildUnit {
  const metadata = PACKAGES[linuxPackage]
  return {
    identity: metadata,
    formats: metadata.formats,
    payload:
      linuxPackage === "base"
        ? basePayload(baseBinaries(paths, machineServices), repoRoot)
        : desktopPayload(requiredPath(paths.desktop, "desktop"), repoRoot),
    debScripts: metadata.maintainerScripts ? BASE_DEB_SCRIPTS : [],
    rpmScripts: metadata.maintainerScripts ? BASE_RPM_SCRIPTS : [],
    debFields: (version) => debFields(linuxPackage, version),
    rpmRequires: linuxPackage === "base" ? BASE_RPM_REQUIRES : [],
    machineUnits: linuxPackage === "base" ? machineUnitNames(machineServices) : [],
  }
}

export function packageUnits(
  packages: readonly LinuxPackage[],
  paths: BinaryPaths,
  repoRoot: string,
  machineServices: readonly MachineService[] = [],
): readonly BuildUnit[] {
  return packages.map((linuxPackage) => packageUnit(linuxPackage, paths, repoRoot, machineServices))
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      desktop: { type: "string" },
      engine: { type: "string" },
      tui: { type: "string" },
      netproxy: { type: "string" },
      logdir: { type: "string" },
      "selinux-module": { type: "string" },
      "machine-services-dir": { type: "string" },
      arch: { type: "string" },
      formats: { type: "string" },
      packages: { type: "string" },
      out: { type: "string" },
      "skip-version-check": { type: "boolean", default: false },
    },
    strict: true,
  })
  const out = requiredPath(values.out, "out")
  const packages = parsePackages(values.packages)
  const formats = parseFormats(values.formats)
  const arch = parseArchitecture(values.arch)
  const machineServices = await machineServicesIn(values["machine-services-dir"])
  const units = packageUnits(packages, values, REPO_ROOT, machineServices)
  const version = packageVersion({
    file: await readVersionFile(),
    stamped: process.env.ELLMGATE_VERSION,
    release: process.env.ELLMGATE_RELEASE?.trim() === "1",
  })
  if (!values["skip-version-check"] && packages.includes("base")) {
    const binaries = baseBinaries(values)
    await checkBinaryVersions(version, [
      { name: "ellmgate-engine", path: binaries.engine },
      { name: "ellmgate-tui", path: binaries.tui },
      { name: "ellmgate-netproxy", path: binaries.netproxy },
      ...machineServices.map((service) => ({ name: service.name, path: service.binary })),
    ])
  }
  await buildPackages({
    version,
    arch,
    out,
    formats,
    units,
    buildTime: buildTime(process.env.SOURCE_DATE_EPOCH, new Date()),
  })
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    process.stderr.write(`build-linux: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  })
}
