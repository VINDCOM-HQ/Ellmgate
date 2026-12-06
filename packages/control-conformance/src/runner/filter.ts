import { basename, dirname } from "node:path"
import { z } from "zod"
import type { ControlCase } from "../case/schema"
import type { CatalogueEntry } from "../catalogue/coverage"

export type FilterSpec = ControlCase.Case & { readonly file: string }

export type CaseFilter = {
  readonly ids: readonly string[] | null
  readonly globs: readonly string[] | null
  readonly areas: readonly string[] | null
}

export function listOption(value: string | undefined): string[] | null {
  if (value === undefined) return null
  const items = value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
  return items.length === 0 ? null : items
}

export function areaOfCatalogueFile(file: string): string {
  return basename(file).replace(/\.controls\.json$/, "")
}

export function areasOf(spec: FilterSpec, catalogue: readonly CatalogueEntry[]): string[] {
  const byId = new Map(catalogue.map((entry) => [entry.id, areaOfCatalogueFile(entry.file)]))
  const proved = spec.proves.flatMap((id) => {
    const area = byId.get(id)
    return area === undefined ? [] : [area]
  })
  return [...new Set([...proved, basename(dirname(spec.file))])]
}

function globMatches(spec: FilterSpec, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => {
    const glob = new Bun.Glob(pattern)
    return glob.match(spec.id) || glob.match(spec.file)
  })
}

export function filterCases<T extends FilterSpec>(
  cases: readonly T[],
  filter: CaseFilter,
  catalogue: readonly CatalogueEntry[],
): T[] {
  return cases.filter(
    (spec) =>
      (filter.ids === null || filter.ids.includes(spec.id)) &&
      (filter.globs === null || globMatches(spec, filter.globs)) &&
      (filter.areas === null || areasOf(spec, catalogue).some((area) => filter.areas?.includes(area))),
  )
}

export type Shard = { readonly index: number; readonly count: number }

const MAX_SHARDS = 64
const ShardText = z
  .string()
  .regex(/^[1-9][0-9]?\/[1-9][0-9]?$/, "--shard needs i/n, for example 1/2")
  .transform((text) => {
    const [index, count] = text.split("/").map(Number)
    return { index: index ?? 0, count: count ?? 0 }
  })
  .refine((shard) => shard.count <= MAX_SHARDS && shard.index <= shard.count, {
    message: `--shard needs 1 <= i <= n <= ${MAX_SHARDS}`,
  })

export function parseShard(value: string | undefined): Shard | null {
  return value === undefined ? null : ShardText.parse(value)
}

export function shardCases<T extends { readonly id: string }>(cases: readonly T[], shard: Shard): T[] {
  const position = new Map([...new Set(cases.map((spec) => spec.id))].sort().map((id, index) => [id, index]))
  return cases.filter((spec) => (position.get(spec.id) ?? 0) % shard.count === shard.index - 1)
}

export function lanesFor(lane: string | undefined, noLive: boolean): ControlCase.Lane[] {
  if (noLive && (lane === "live" || lane === "all"))
    throw new Error("--no-live runs only the deterministic lane, so it cannot be combined with --lane live or all")
  if (lane === undefined || lane === "deterministic") return ["deterministic"]
  if (lane === "live") return ["live"]
  if (lane === "all") return ["deterministic", "live"]
  throw new Error(`unknown lane ${lane}`)
}
