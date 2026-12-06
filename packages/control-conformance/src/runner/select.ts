import type { Pack } from "../case/pack"
import { ControlCase } from "../case/schema"

export const HARNESS_GLOBS = ["packages/control-conformance/src/**"] as const

type Spec = ControlCase.Case & { readonly file: string }
type Cell = Pack.Cell & { readonly packManifest: string }

const compiled = new Map<string, Bun.Glob>()

function glob(pattern: string): Bun.Glob {
  const existing = compiled.get(pattern)
  if (existing !== undefined) return existing
  const created = new Bun.Glob(pattern)
  compiled.set(pattern, created)
  return created
}

function matchesAny(path: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => glob(pattern).match(path))
}

export function inputsFor(spec: Spec, cell: Cell | null): string[] {
  const own = [spec.file, ...spec.covers, ...HARNESS_GLOBS]
  return cell === null ? own : [...own, ...cell.sources, cell.packManifest]
}

function hasCell(spec: Spec, cell: Cell): boolean {
  return (
    ControlCase.expectationFor(spec, "deterministic", cell.id) !== null ||
    ControlCase.expectationFor(spec, "live", cell.id) !== null
  )
}

export function isAffected(spec: Spec, cells: readonly Cell[], changed: readonly string[]): boolean {
  const inputs = [spec.file, ...spec.covers, ...HARNESS_GLOBS]
  if (changed.some((path) => path === spec.file || matchesAny(path, inputs))) return true
  return cells
    .filter((cell) => hasCell(spec, cell))
    .some((cell) => changed.some((path) => matchesAny(path, [...cell.sources, cell.packManifest])))
}

export function selectAffected<T extends Spec>(
  cases: readonly T[],
  cells: readonly Cell[],
  changed: readonly string[],
): T[] {
  return cases.filter((spec) => isAffected(spec, cells, changed))
}

export function coveredPaths(inputs: readonly string[], files: readonly string[]): string[] {
  return files.filter((path) => matchesAny(path, inputs))
}
