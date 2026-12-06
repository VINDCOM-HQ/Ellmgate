import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { Control } from "./schema"

export type CatalogueEntry = Control.Entry & { readonly file: string; readonly pack: string }

export type ProvingCase = {
  readonly id: string
  readonly pack: string
  readonly file: string
  readonly proves: readonly string[]
  readonly surfaces: readonly string[]
  readonly knownGap?: string
  readonly knownGapPlatforms?: readonly string[]
}

export type Status = "case" | "platform-gap" | "known-gap" | "test" | "waived" | "missing"

export type Cell = {
  readonly control: string
  readonly surface: Control.Surface
  readonly status: Status
  readonly by: readonly string[]
}

export type Report = {
  readonly cells: readonly Cell[]
  readonly problems: readonly string[]
}

function caseCell(control: CatalogueEntry, surface: Control.Surface, cases: readonly ProvingCase[]): Cell | null {
  const proving = cases.filter((spec) => spec.proves.includes(control.id) && spec.surfaces.includes(surface))
  if (proving.length === 0) return null
  const holding = proving.filter((spec) => spec.knownGap === undefined)
  if (holding.length > 0) return { control: control.id, surface, status: "case", by: holding.map((spec) => spec.id) }
  const elsewhere = proving.filter((spec) => spec.knownGapPlatforms !== undefined)
  if (elsewhere.length > 0)
    return {
      control: control.id,
      surface,
      status: "platform-gap",
      by: elsewhere.map((spec) => `${spec.id} (known gap on ${(spec.knownGapPlatforms ?? []).join(", ")})`),
    }
  return { control: control.id, surface, status: "known-gap", by: proving.map((spec) => spec.id) }
}

function proofCell(control: CatalogueEntry, surface: Control.Surface): Cell | null {
  const proofs = control.proofs.filter((proof) => proof.surface === surface)
  if (proofs.length === 0) return null
  return { control: control.id, surface, status: "test", by: proofs.map((proof) => `${proof.test}: ${proof.name}`) }
}

function waiverCell(control: CatalogueEntry, surface: Control.Surface): Cell | null {
  const waiver = control.waivers.find((item) => item.surface === surface)
  return waiver === undefined ? null : { control: control.id, surface, status: "waived", by: [waiver.reason] }
}

export function proofProblems(repoRoot: string, controls: readonly CatalogueEntry[]): string[] {
  return controls.flatMap((control) =>
    control.proofs.flatMap((proof) => {
      const path = join(repoRoot, proof.test)
      if (!existsSync(path)) return [`${control.id}: the proof ${proof.test} does not exist`]
      if (!readFileSync(path, "utf8").includes(proof.name))
        return [`${control.id}: the proof ${proof.test} has no test named "${proof.name}"`]
      return []
    }),
  )
}

function caseProblems(controls: readonly CatalogueEntry[], cases: readonly ProvingCase[]): string[] {
  const known = new Map(controls.map((control) => [control.id, control]))
  return cases.flatMap((spec) =>
    spec.proves.flatMap((id) => {
      const control = known.get(id)
      if (control === undefined) return [`${spec.file}: proves ${id}, which is not in the catalogue`]
      if (control.edition === "enterprise" && spec.pack !== control.pack)
        return [`${spec.file}: proves the Enterprise control ${id} from the ${spec.pack} pack`]
      const off = spec.surfaces.filter((surface) => !control.surfaces.includes(surface as Control.Surface))
      return off.map((surface) => `${spec.file}: runs on ${surface}, which ${id} does not list`)
    }),
  )
}

function duplicateProblems(controls: readonly CatalogueEntry[]): string[] {
  const seen = new Map<string, string>()
  return controls.flatMap((control) => {
    const previous = seen.get(control.id)
    seen.set(control.id, control.file)
    return previous === undefined ? [] : [`control ${control.id} is declared in ${previous} and ${control.file}`]
  })
}

export function coverage(repoRoot: string, controls: readonly CatalogueEntry[], cases: readonly ProvingCase[]): Report {
  const cells = controls.flatMap((control) =>
    control.surfaces.map(
      (surface) =>
        caseCell(control, surface, cases) ??
        proofCell(control, surface) ??
        waiverCell(control, surface) ?? { control: control.id, surface, status: "missing" as const, by: [] },
    ),
  )
  return {
    cells,
    problems: [...duplicateProblems(controls), ...caseProblems(controls, cases), ...proofProblems(repoRoot, controls)],
  }
}

export function markdownCoverage(report: Report): string {
  const counts = (["case", "known-gap", "test", "waived", "missing", "platform-gap"] as const).map(
    (status) => `${status}: ${report.cells.filter((cell) => cell.status === status).length}`,
  )
  const rows = report.cells.map(
    (cell) =>
      `| \`${cell.control}\` | ${cell.surface} | ${cell.status} | ${cell.by.join("; ").replaceAll("|", "\\|")} |`,
  )
  return [
    `${counts.join(", ")}`,
    "",
    "| Control | Surface | Status | Proved by |",
    "| --- | --- | --- | --- |",
    ...rows,
  ].join("\n")
}
