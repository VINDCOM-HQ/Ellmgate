import type { Pack } from "../case/pack"
import { type CatalogueEntry, type Cell, coverage, type ProvingCase, type Report } from "./coverage"

export function packCoverage(repoRoot: string, packs: readonly Pack.Loaded[]): Report {
  const controls: CatalogueEntry[] = packs.flatMap((pack) => [...pack.controls])
  const cases: ProvingCase[] = packs.flatMap((pack) =>
    pack.cases.map((spec) => ({
      id: spec.id,
      pack: pack.id,
      file: spec.file,
      proves: spec.proves,
      surfaces: spec.surfaces,
      ...(spec.knownGap === undefined ? {} : { knownGap: spec.knownGap }),
      ...(spec.knownGapPlatforms === undefined ? {} : { knownGapPlatforms: spec.knownGapPlatforms }),
    })),
  )
  return coverage(repoRoot, controls, cases)
}

const OPEN_STATUSES: ReadonlySet<Cell["status"]> = new Set(["missing", "known-gap", "platform-gap"])

function openReason(cell: Cell): string {
  if (cell.status === "missing") return "no case, named test or waiver"
  if (cell.status === "platform-gap") return `fails on a supported platform (${cell.by.join(", ")})`
  return `known gap (${cell.by.join(", ")})`
}

export function gateFailures(report: Report): string[] {
  const open = report.cells
    .filter((cell) => OPEN_STATUSES.has(cell.status))
    .map((cell) => `${cell.control} on ${cell.surface}: ${openReason(cell)}`)
  return [...report.problems, ...open]
}
