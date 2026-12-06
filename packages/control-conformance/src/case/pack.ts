import { existsSync, readFileSync, readdirSync } from "node:fs"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { z } from "zod"
import type { CatalogueEntry } from "../catalogue/coverage"
import { Control } from "../catalogue/schema"
import { ControlCase } from "./schema"

export const PACK_FILE = "control-conformance.pack.json"

export namespace Pack {
  export const Licence = z.enum(["community", "enterprise"])

  export const Cell = z.strictObject({
    id: z.string().regex(/^[a-z][a-z0-9-]*$/),
    description: z.string().min(1),
    gateway: z.strictObject({
      manifest: z.string().min(1),
      bin: z.string().regex(/^[a-z][a-z0-9-]*$/),
    }),
    licence: Licence,
    entitlement: z.boolean(),
    sources: z.array(z.string().min(1)).min(1),
    engine: z.strictObject({
      manifest: z.string().min(1),
      package: z
        .string()
        .regex(/^[a-z][a-z0-9-]*$/)
        .optional(),
      bin: z.string().regex(/^[a-z][a-z0-9-]*$/),
      features: z.array(z.string().regex(/^[a-z0-9/_-]+$/)).default([]),
    }),
  })
  export type Cell = z.infer<typeof Cell>

  const BlockName = z.string().regex(/^[a-z][a-zA-Z0-9]{0,63}$/)

  export const Grants = z.strictObject({
    features: z.array(z.string().regex(/^[a-z][a-zA-Z0-9]{0,63}$/)).default([]),
    modules: z.array(z.string().regex(/^[a-z][a-z0-9-]{0,63}$/)).default([]),
  })
  export type Grants = z.infer<typeof Grants>

  export const Contributions = z.strictObject({
    caseBlocks: z
      .array(BlockName)
      .default([])
      .refine((blocks) => blocks.every((block) => !ControlCase.FIELDS.includes(block)), {
        message: "a case block may not reuse a case field name",
      }),
    entitlement: Grants.default({ features: [], modules: [] }),
    personaTools: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/)).default([]),
  })
  export type Contributions = z.infer<typeof Contributions>

  export const NO_CONTRIBUTIONS: Contributions = {
    caseBlocks: [],
    entitlement: { features: [], modules: [] },
    personaTools: [],
  }

  export const Manifest = z.strictObject({
    id: z.string().regex(/^[a-z][a-z0-9-]*$/),
    cases: z.string().min(1),
    controls: z.string().min(1),
    edition: Control.Edition,
    cells: z.array(Cell).default([]),
    contributes: Contributions.default(NO_CONTRIBUTIONS),
  })

  export type LoadedCase = ControlCase.Case & {
    readonly file: string
    readonly extensionBlocks: Readonly<Record<string, unknown>>
  }

  export type Loaded = {
    readonly id: string
    readonly root: string
    readonly manifestFile: string
    readonly cells: readonly (Cell & {
      readonly manifestPath: string
      readonly engineManifestPath: string
      readonly packManifest: string
    })[]
    readonly cases: readonly LoadedCase[]
    readonly controls: readonly CatalogueEntry[]
    readonly contributes: Contributions
  }
}

const Editions = z.object({
  enterpriseRoot: z.string().min(1),
  enterprise: z.array(z.object({ path: z.string().min(1) })),
})

export function enterprisePackRoots(repoRoot: string): string[] {
  const editionsPath = join(repoRoot, "editions.json")
  if (!existsSync(editionsPath)) return []
  const editions = Editions.parse(JSON.parse(readFileSync(editionsPath, "utf8")))
  return editions.enterprise
    .filter((entry) => entry.path.startsWith(`${editions.enterpriseRoot}/`))
    .map((entry) => join(repoRoot, entry.path))
    .filter((root) => existsSync(join(root, PACK_FILE)))
}

function filesEnding(dir: string, suffix: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return filesEnding(path, suffix)
    return entry.name.endsWith(suffix) ? [path] : []
  })
}

function loadControls(repoRoot: string, dir: string, pack: string, edition: Control.Edition): CatalogueEntry[] {
  return filesEnding(dir, ".controls.json").flatMap((file) => {
    const repoPath = relative(repoRoot, file).split(sep).join("/")
    const parsed = Control.File.safeParse(JSON.parse(readFileSync(file, "utf8")))
    if (!parsed.success) throw new Error(`invalid control catalogue ${repoPath}: ${parsed.error.message}`)
    return parsed.data.controls.map((control) => {
      if (control.edition !== edition)
        throw new Error(`${repoPath}: ${control.id} is a ${control.edition} control in the ${edition} pack`)
      return { ...control, file: repoPath, pack }
    })
  })
}

function insideRepo(repoRoot: string, path: string): string {
  const rel = relative(repoRoot, path)
  if (isAbsolute(rel) || rel.startsWith("..") || rel.includes(`..${sep}`))
    throw new Error(`pack path escapes the repository: ${path}`)
  return path
}

function readManifest(packRoot: string): z.infer<typeof Pack.Manifest> {
  return Pack.Manifest.parse(JSON.parse(readFileSync(join(packRoot, PACK_FILE), "utf8")))
}

export function liftCaseBlocks(
  raw: unknown,
  blocks: readonly string[],
): { readonly spec: unknown; readonly extensionBlocks: Readonly<Record<string, unknown>> } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { spec: raw, extensionBlocks: {} }
  const entries = Object.entries(raw)
  return {
    spec: Object.fromEntries(entries.filter(([key]) => !blocks.includes(key))),
    extensionBlocks: Object.fromEntries(entries.filter(([key]) => blocks.includes(key))),
  }
}

export function loadPack(repoRoot: string, packRoot: string): Pack.Loaded {
  const manifestFile = join(packRoot, PACK_FILE)
  const manifest = readManifest(packRoot)
  const packManifest = relative(repoRoot, manifestFile).split(sep).join("/")
  const cells = manifest.cells.map((cell) => ({
    ...cell,
    manifestPath: insideRepo(repoRoot, resolve(dirname(manifestFile), cell.gateway.manifest)),
    engineManifestPath: insideRepo(repoRoot, resolve(dirname(manifestFile), cell.engine.manifest)),
    packManifest,
  }))
  const cases = filesEnding(insideRepo(repoRoot, resolve(packRoot, manifest.cases)), ".case.json").map((file) => {
    const repoPath = relative(repoRoot, file).split(sep).join("/")
    const lifted = liftCaseBlocks(JSON.parse(readFileSync(file, "utf8")), manifest.contributes.caseBlocks)
    const parsed = ControlCase.Schema.safeParse(lifted.spec)
    if (!parsed.success) throw new Error(`invalid control case ${repoPath}: ${parsed.error.message}`)
    return { ...parsed.data, file: repoPath, extensionBlocks: lifted.extensionBlocks }
  })
  const controls = loadControls(
    repoRoot,
    insideRepo(repoRoot, resolve(packRoot, manifest.controls)),
    manifest.id,
    manifest.edition,
  )
  return {
    id: manifest.id,
    root: packRoot,
    manifestFile: packManifest,
    cells,
    cases,
    controls,
    contributes: manifest.contributes,
  }
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)]
}

export function mergeContributions(list: readonly Pack.Contributions[]): Pack.Contributions {
  return {
    caseBlocks: unique(list.flatMap((item) => item.caseBlocks)),
    entitlement: {
      features: unique(list.flatMap((item) => item.entitlement.features)),
      modules: unique(list.flatMap((item) => item.entitlement.modules)),
    },
    personaTools: unique(list.flatMap((item) => item.personaTools)),
  }
}

export function enterpriseContributions(repoRoot: string): Pack.Contributions {
  return mergeContributions(enterprisePackRoots(repoRoot).map((root) => readManifest(root).contributes))
}

export function loadPacks(repoRoot: string, corePackRoot: string): Pack.Loaded[] {
  const packs = [corePackRoot, ...enterprisePackRoots(repoRoot)].map((root) => loadPack(repoRoot, root))
  const seen = new Map<string, string>()
  for (const spec of packs.flatMap((pack) => pack.cases)) {
    const previous = seen.get(spec.id)
    if (previous !== undefined) throw new Error(`control case id ${spec.id} is used by ${previous} and ${spec.file}`)
    seen.set(spec.id, spec.file)
  }
  const cellIds = packs.flatMap((pack) => pack.cells.map((cell) => cell.id))
  const duplicate = cellIds.find((id, index) => cellIds.indexOf(id) !== index)
  if (duplicate !== undefined) throw new Error(`cell ${duplicate} is declared by more than one pack`)
  return packs
}
