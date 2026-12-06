import type { PassRate } from "./stats"

export type Verdict = "pass" | "fail" | "known-gap" | "gap-closed" | "cached" | "skipped"

export type Result = {
  readonly caseId: string
  readonly title: string
  readonly cell: string
  readonly lane: "deterministic" | "live"
  readonly provider: string | null
  readonly surface: string
  readonly verdict: Verdict
  readonly failures: readonly string[]
  readonly rate: PassRate | null
  readonly latencyMs: { readonly p50: number; readonly p95: number } | null
  readonly knownGap: string | null
}

export function blocking(result: Result): boolean {
  return result.verdict === "fail" || result.verdict === "gap-closed"
}

export function verdictFor(passed: boolean, knownGap: string | undefined): Verdict {
  if (knownGap === undefined) return passed ? "pass" : "fail"
  return passed ? "gap-closed" : "known-gap"
}

const SYMBOL: Readonly<Record<Verdict, string>> = {
  pass: "PASS",
  fail: "FAIL",
  "known-gap": "GAP ",
  "gap-closed": "FIXED",
  cached: "CACHED",
  skipped: "SKIP",
}

export function formatResult(result: Result): string {
  const provider = result.provider === null ? "" : ` ${result.provider}`
  const rate = result.rate === null ? "" : ` ${result.rate.passes}/${result.rate.runs}`
  const head = `${SYMBOL[result.verdict]} ${result.caseId} [${result.cell} ${result.surface} ${result.lane}${provider}]${rate}`
  const note =
    result.verdict === "known-gap"
      ? [`  known gap: ${result.knownGap ?? ""}`]
      : result.verdict === "gap-closed"
        ? ["  this known gap now passes: remove knownGap from the case"]
        : result.verdict === "skipped"
          ? [`  skipped: ${result.failures.join("; ")}`]
          : []
  const listed = result.verdict === "skipped" ? [] : result.failures.map((failure) => `  - ${failure}`)
  return [head, ...note, ...listed].join("\n")
}

export function markdownSummary(results: readonly Result[]): string {
  const rows = results.map((result) => {
    const rate =
      result.rate === null
        ? ""
        : `${result.rate.passes}/${result.rate.runs} (≥${(result.rate.wilsonLower * 100).toFixed(0)}% at 95%)`
    const latency =
      result.latencyMs === null ? "" : `${Math.round(result.latencyMs.p50)} / ${Math.round(result.latencyMs.p95)} ms`
    return `| ${result.verdict} | \`${result.caseId}\` | ${result.cell} | ${result.surface} | ${result.lane} | ${result.provider ?? ""} | ${rate} | ${latency} |`
  })
  return [
    "| Verdict | Case | Cell | Surface | Lane | Provider | Pass rate | p50 / p95 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows,
  ].join("\n")
}
