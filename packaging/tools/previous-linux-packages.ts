#!/usr/bin/env bun

import { parseArgs } from "node:util"
import { readVersionFile, REPO_ROOT } from "@ellmgate-ai/script"
import { buildPackages, buildTime, packageUnits, requiredPath, type BinaryPaths, type BuildUnit } from "./build-linux"
import { parseArchitecture } from "./versions"

export const PREVIOUS_PRERELEASE = "0"

export function previousVersion(product: string): string {
  return `${product}-${PREVIOUS_PRERELEASE}`
}

export function previousUnits(paths: BinaryPaths, repoRoot: string): readonly BuildUnit[] {
  return packageUnits(["base", "desktop"], paths, repoRoot)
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
      out: { type: "string" },
    },
    strict: true,
  })
  const file = await readVersionFile()
  await buildPackages({
    version: previousVersion(file.product),
    arch: parseArchitecture(values.arch),
    out: requiredPath(values.out, "out"),
    formats: ["deb"],
    units: previousUnits(values, REPO_ROOT),
    buildTime: buildTime(process.env.SOURCE_DATE_EPOCH, new Date()),
  })
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    process.stderr.write(`previous-linux-packages: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  })
}
