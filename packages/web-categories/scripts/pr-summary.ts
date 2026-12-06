import { readFile } from "node:fs/promises"
import { z } from "zod"
import { PackManifest } from "../src/manifest"

const Report = z.object({
  manifest: PackManifest,
  churn: z.array(z.object({ id: z.string(), previous: z.number(), next: z.number(), churn: z.number() })),
  sources: z.array(
    z.object({
      id: z.string(),
      category: z.string(),
      stats: z.object({
        accepted: z.number(),
        invalid: z.number(),
        publicSuffix: z.number(),
        privateSectionParent: z.number(),
      }),
    }),
  ),
  merge: z.record(z.string(), z.number()),
  failures: z.array(z.object({ gate: z.string(), message: z.string() })),
})

function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`
}

async function main(): Promise<void> {
  const [reportPath, previousPath] = process.argv.slice(2)
  if (!reportPath) throw new Error("usage: bun scripts/pr-summary.ts <report.json> [previous-manifest.json]")
  const report = Report.parse(JSON.parse(await readFile(reportPath, "utf8")))
  const previous = previousPath ? PackManifest.parse(JSON.parse(await readFile(previousPath, "utf8"))) : null
  const previousSources = new Map((previous?.sources ?? []).map((source) => [source.name, source]))
  const churnRows = report.churn.map(
    (row) => `| ${row.id} | ${row.previous} | ${row.next} | ${row.next - row.previous} | ${percent(row.churn)} |`,
  )
  const sourceRows = report.manifest.sources.map((source) => {
    const before = previousSources.get(source.name)
    const commit = source.commit ? source.commit.slice(0, 12) : "n/a"
    const previousCommit = before?.commit ? before.commit.slice(0, 12) : "n/a"
    return `| ${source.name} | ${source.licence} | ${previousCommit} -> ${commit} | ${before?.entries ?? 0} -> ${source.entries} |`
  })
  const parseRows = report.sources.map(
    (source) =>
      `| ${source.id} | ${source.category} | ${source.stats.accepted} | ${source.stats.invalid} | ${source.stats.publicSuffix} | ${source.stats.privateSectionParent} |`,
  )
  const lines = [
    `## Web category pack ${report.manifest.version}`,
    "",
    `Pack sha256 \`${report.manifest.sha256}\`, ${report.manifest.entryCount} entries.`,
    "",
    "### Counts per category",
    "",
    "| Category | Before | After | Change | Churn |",
    "| --- | --- | --- | --- | --- |",
    ...churnRows,
    "",
    "### Sources",
    "",
    "| Source | Licence | Commit | Entries |",
    "| --- | --- | --- | --- |",
    ...sourceRows,
    "",
    "### Parsing",
    "",
    "| List | Category | Accepted | Invalid | Public suffix | PSL private parent |",
    "| --- | --- | --- | --- | --- | --- |",
    ...parseRows,
    "",
    `Merge: ${Object.entries(report.merge)
      .map(([key, value]) => `${key} ${value}`)
      .join(", ")}.`,
    "",
    report.failures.length > 0
      ? `### Gate failures\n\n${report.failures.map((failure) => `- [${failure.gate}] ${failure.message}`).join("\n")}`
      : "All build gates passed (safety net, public suffix, churn, non-empty categories, pinned sha256).",
    "",
    "Review the counts, spot check new entries with the admin console Test a domain tool, and merge when satisfied.",
    "",
  ]
  process.stdout.write(lines.join("\n"))
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})
