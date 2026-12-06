import path from "node:path"
import { z } from "zod"
import type { RustSource } from "./config"
import type { Component } from "./component"

const CargoTarget = z.object({ kind: z.array(z.string()) })

const CargoPackage = z.object({
  id: z.string(),
  name: z.string(),
  version: z.string(),
  license: z.string().nullable(),
  license_file: z.string().nullable(),
  manifest_path: z.string(),
  source: z.string().nullable(),
  repository: z.string().nullable(),
  targets: z.array(CargoTarget),
})
type CargoPackage = z.infer<typeof CargoPackage>

const DepKind = z.object({ kind: z.string().nullable() })

const ResolveNode = z.object({
  id: z.string(),
  deps: z.array(z.object({ pkg: z.string(), dep_kinds: z.array(DepKind) })),
})

export const CargoMetadata = z.object({
  packages: z.array(CargoPackage),
  workspace_members: z.array(z.string()),
  resolve: z.object({ nodes: z.array(ResolveNode) }),
})
export type CargoMetadata = z.infer<typeof CargoMetadata>

export type MetadataLoader = (manifest: string, target: string) => Promise<CargoMetadata>

export function cargoMetadataLoader(root: string): MetadataLoader {
  return async (manifest, target) => {
    const proc = Bun.spawn(
      [
        "cargo",
        "metadata",
        "--format-version",
        "1",
        "--locked",
        "--filter-platform",
        target,
        "--manifest-path",
        path.join(root, manifest),
      ],
      { cwd: root, stdout: "pipe", stderr: "pipe" },
    )
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    if (code !== 0) throw new Error(`cargo metadata failed for ${manifest} (${target}): ${stderr.trim()}`)
    const parsed = CargoMetadata.safeParse(JSON.parse(stdout))
    if (!parsed.success) throw new Error(`cargo metadata for ${manifest} has an unexpected shape`)
    return parsed.data
  }
}

function isProcMacro(pkg: CargoPackage): boolean {
  return pkg.targets.some((target) => target.kind.includes("proc-macro"))
}

function normaliseRepository(value: string | null): string {
  if (value === null) return ""
  return value
    .trim()
    .replace(/\.git$/, "")
    .replace(/\/+$/, "")
}

function toComponent(pkg: CargoPackage): Component {
  const dir = path.dirname(pkg.manifest_path)
  return {
    ecosystem: "crate",
    name: pkg.name,
    version: pkg.version,
    licence: pkg.license ?? (pkg.license_file === null ? "UNKNOWN" : "SEE LICENSE FILE"),
    repository: normaliseRepository(pkg.repository),
    dir,
    licenceFile: pkg.license_file === null ? "" : path.resolve(dir, pkg.license_file),
  }
}

export function shippedCrates(metadata: CargoMetadata, rootPackage: string): Component[] {
  const packages = new Map(metadata.packages.map((pkg) => [pkg.id, pkg] as const))
  const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node] as const))
  const rootId = metadata.workspace_members.find((id) => packages.get(id)?.name === rootPackage)
  if (rootId === undefined) throw new Error(`cargo package ${rootPackage} is not a workspace member`)
  const seen = new Set<string>([rootId])
  const queue = [rootId]
  const found: Component[] = []
  while (queue.length > 0) {
    const id = queue.shift() ?? ""
    const node = nodes.get(id)
    const pkg = packages.get(id)
    if (node === undefined || pkg === undefined) continue
    if (pkg.source !== null) found.push(toComponent(pkg))
    if (id !== rootId && isProcMacro(pkg)) continue
    const normal = node.deps.filter((dep) => dep.dep_kinds.some((kind) => kind.kind === null)).map((dep) => dep.pkg)
    const fresh = normal.filter((dep) => !seen.has(dep))
    fresh.forEach((dep) => seen.add(dep))
    queue.push(...fresh)
  }
  return found
}

export async function collectRust(source: RustSource, load: MetadataLoader): Promise<Component[]> {
  const perTarget = await Promise.all(
    source.targets.map(async (target) => shippedCrates(await load(source.manifest, target), source.package)),
  )
  return perTarget.flat()
}
