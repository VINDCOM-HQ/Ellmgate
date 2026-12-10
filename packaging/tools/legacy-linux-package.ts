#!/usr/bin/env bun

import { parseArgs } from "node:util"
import { REPO_ROOT } from "@ellmgate-ai/script"
import {
  baseBinaries,
  buildPackages,
  buildTime,
  parseFormats,
  requiredPath,
  type BinaryPaths,
  type BuildUnit,
} from "./build-linux"
import {
  BASE_DEB_SCRIPTS,
  BASE_RPM_REQUIRES,
  BASE_RPM_SCRIPTS,
  basePayload,
  desktopPayload,
  PACKAGE_FORMATS,
  PACKAGES,
  type PackageIdentity,
} from "./linux-layout"
import { parseArchitecture } from "./versions"

export const LEGACY_VERSION = "0.0.1"

export const LEGACY_IDENTITY: PackageIdentity = {
  name: PACKAGES.base.name,
  summary: "Ellmgate desktop app, engine and terminal client",
  description:
    "The single Ellmgate package before the desktop app moved to ellmgate-desktop. Built only to test upgrades from that layout.",
}

export function legacyUnit(paths: BinaryPaths, repoRoot: string): BuildUnit {
  const desktop = desktopPayload(requiredPath(paths.desktop, "desktop"), repoRoot).filter(
    (file) => !file.target.startsWith(`/usr/share/doc/${PACKAGES.desktop.name}/`),
  )
  return {
    identity: LEGACY_IDENTITY,
    formats: PACKAGE_FORMATS,
    payload: [...basePayload(baseBinaries(paths), repoRoot), ...desktop],
    debScripts: BASE_DEB_SCRIPTS,
    rpmScripts: [
      ...BASE_RPM_SCRIPTS.filter(([scriptlet]) => scriptlet !== "postun"),
      ["postun", "legacy/rpm-postun.sh"],
    ],
    debFields: () => [["Depends", [...PACKAGES.base.debDepends, ...PACKAGES.desktop.debDepends].join(", ")]],
    rpmRequires: BASE_RPM_REQUIRES,
    machineUnits: [],
  }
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
      arch: { type: "string" },
      formats: { type: "string" },
      out: { type: "string" },
    },
    strict: true,
  })
  await buildPackages({
    version: LEGACY_VERSION,
    arch: parseArchitecture(values.arch),
    out: requiredPath(values.out, "out"),
    formats: parseFormats(values.formats),
    units: [legacyUnit(values, REPO_ROOT)],
    buildTime: buildTime(process.env.SOURCE_DATE_EPOCH, new Date()),
  })
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    process.stderr.write(`legacy-linux-package: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  })
}
