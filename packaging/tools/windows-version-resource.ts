import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { REPO_ROOT } from "@ellmgate-ai/script"
import type { MSI_SIDECARS } from "./build-msi"

export type ResourceBinary = {
  readonly crateDir: string
  readonly binTarget: string
  readonly shippedName: (typeof MSI_SIDECARS)[number]
  readonly description: string
}

export const RESOURCE_HELPER_DIR = "packages/windows-resource-rs"

export const COMMUNITY_RESOURCE_BINARIES: readonly ResourceBinary[] = [
  {
    crateDir: "packages/ellmgate-engine/crates/ellmgate-engine",
    binTarget: "ellmgate-engine",
    shippedName: "ellmgate-engine",
    description: "Ellmgate engine",
  },
  {
    crateDir: "packages/ellmgate-tui/crates/ellmgate-tui",
    binTarget: "ellmgate-tui",
    shippedName: "ellmgate-tui",
    description: "Ellmgate terminal client",
  },
  {
    crateDir: "packages/sandbox-netproxy",
    binTarget: "ellmgate-netproxy",
    shippedName: "ellmgate-netproxy",
    description: "Ellmgate network proxy",
  },
  {
    crateDir: "packages/sandbox-win",
    binTarget: "ellmgate-sandbox",
    shippedName: "ellmgate-sandbox",
    description: "Ellmgate Windows sandbox",
  },
]

const read = (root: string, relative: string) => readFileSync(path.join(root, relative), "utf8")

export function embedCall(binary: ResourceBinary): string {
  return [
    "ellmgate_windows_resource::embed(",
    `        "${binary.binTarget}",`,
    "        &Binary {",
    `            shipped_name: "${binary.shippedName}",`,
    `            file_description: "${binary.description}",`,
    "        },",
    "    )",
  ].join("\n")
}

export function resourceWiringProblems(binary: ResourceBinary, root: string = REPO_ROOT): string[] {
  const manifestPath = `${binary.crateDir}/Cargo.toml`
  const scriptPath = `${binary.crateDir}/build.rs`
  if (!existsSync(path.join(root, manifestPath))) return [`${manifestPath} is missing`]
  if (!existsSync(path.join(root, scriptPath))) return [`${scriptPath} is missing`]
  const manifest = read(root, manifestPath)
  const script = read(root, scriptPath)
  const helper = path
    .relative(path.join(root, binary.crateDir), path.join(root, RESOURCE_HELPER_DIR))
    .split(path.sep)
    .join("/")
  const split = manifest.indexOf("[build-dependencies]")
  const problems: string[] = []
  if (!script.includes(embedCall(binary))) problems.push(`${scriptPath} does not embed ${binary.shippedName} details`)
  if (script.includes("embed_resource::") || script.includes("VERSIONINFO")) {
    problems.push(`${scriptPath} compiles a resource itself instead of through ${RESOURCE_HELPER_DIR}`)
  }
  if (!manifest.includes(`[[bin]]\nname = "${binary.binTarget}"`)) {
    problems.push(`${manifestPath} has no bin target ${binary.binTarget}`)
  }
  if (split < 0 || !manifest.slice(split).includes(`ellmgate-windows-resource = { path = "${helper}" }`)) {
    problems.push(`${manifestPath} does not take ${RESOURCE_HELPER_DIR} as a build dependency`)
  }
  if (split >= 0 && manifest.slice(0, split).includes("ellmgate-windows-resource")) {
    problems.push(`${manifestPath} takes ${RESOURCE_HELPER_DIR} as more than a build dependency`)
  }
  return problems
}
