#!/usr/bin/env bun
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { loadPacks, type Pack } from "./case/pack"
import { ControlCase } from "./case/schema"
import { changedSince, stagedPaths } from "./runner/git"
import { markdownCoverage } from "./catalogue/coverage"
import { gateFailures, packCoverage } from "./catalogue/gate"
import { findLeaks, keyNeedles, type Needle, scrub, stateNeedles } from "./runner/leaks"
import { blocking, formatResult, markdownSummary, type Result } from "./runner/results"
import { cellsOf, type LoadedCase, runCells } from "./runner/runner"
import { selectAffected } from "./runner/select"
import { filterCases, lanesFor, listOption, parseShard, shardCases } from "./runner/filter"
import { principalNeedles } from "./runner/leaks"
import { LIVE_KEY_ENV } from "./stack/provision"
import { down, openStack, status, up } from "./stack/stack"
import { loadState, type StackState, stateDir } from "./stack/state"

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..")
const CORE_PACK = resolve(import.meta.dir, "..")

const USAGE = `usage: control-conformance <command>
  up                         start the local conformance stack (Docker, console, fakes)
  down                       stop it, drop its databases and containers, and clear its state
  status                     show which stack processes are running
  list                       list every control case and its cells
  run [options]              run cases
    --lane deterministic|live|all   (default deterministic)
    --cell <id,...>                 only these cells
    --case <id,...>                 only these cases
    --case-glob <glob,...>          only cases whose id or file matches a glob
    --area <area,...>               only cases proving controls in these catalogue areas
                                    (or kept in a cases/<area> folder)
    --no-live                       deterministic lane only; live keys are never read
    --shard <i>/<n>                 only shard i of n: the selected case ids sorted and
                                    dealt round robin, so n runs together cover each case once
    --changed-since <ref>           only cases affected by changes since <ref>
    --no-cache                      run cases even when an earlier pass is cached
    --report <file>                 write the results as JSON
  pre-commit [--skip-live]   run the cases the staged changes affect, both lanes
  scan-leaks [--report <file>] [path...]
                             check the stack folder, the report, the step summary and any
                             given paths for harness secrets, provider keys and tokens
  coverage [--report <file>] check every catalogued control has a case, named test or waiver
                             on each surface it lists; writes the table as markdown`

function liveKeys(): Partial<Record<ControlCase.Provider, string>> {
  return Object.fromEntries(
    ControlCase.Provider.options.flatMap((provider) => {
      const value = process.env[LIVE_KEY_ENV[provider]]?.trim()
      return value === undefined || value.length === 0 ? [] : [[provider, value]]
    }),
  )
}

function writeReport(path: string | undefined, results: readonly Result[], needles: readonly Needle[]): void {
  if (path !== undefined) {
    mkdirSync(dirname(resolve(path)), { recursive: true })
    writeFileSync(resolve(path), scrub(JSON.stringify({ results }, null, 2), needles))
  }
  const summary = process.env.GITHUB_STEP_SUMMARY
  if (summary !== undefined && results.length > 0) {
    appendFileSync(summary, scrub(`\n## Control conformance\n\n${markdownSummary(results)}\n`, needles))
  }
}

function outputNeedles(state: StackState | null): Needle[] {
  return [...stateNeedles(state), ...keyNeedles(process.env, Object.values(LIVE_KEY_ENV))]
}

function coverageCommand(markdownPath: string | undefined): number {
  const report = packCoverage(REPO_ROOT, loadPacks(REPO_ROOT, CORE_PACK))
  const failures = gateFailures(report)
  const markdown = markdownCoverage(report)
  if (markdownPath !== undefined) {
    mkdirSync(dirname(resolve(markdownPath)), { recursive: true })
    writeFileSync(resolve(markdownPath), `${markdown}\n`)
  }
  const summary = process.env.GITHUB_STEP_SUMMARY
  if (summary !== undefined) appendFileSync(summary, `\n## Control coverage\n\n${markdown}\n`)
  for (const failure of failures) process.stderr.write(`control coverage: ${failure}\n`)
  process.stdout.write(`control coverage: ${markdown.split("\n")[0]}\n`)
  return failures.length === 0 ? 0 : 1
}

function scanLeaks(report: string | undefined, extra: readonly string[]): number {
  const dir = stateDir(REPO_ROOT)
  const state = loadState(dir)
  const cases = loadPacks(REPO_ROOT, CORE_PACK).flatMap((pack) => pack.cases)
  const needles = [...outputNeedles(state), ...principalNeedles(state, cases)]
  const roots = [dir, report, process.env.GITHUB_STEP_SUMMARY, ...extra].flatMap((path) =>
    path === undefined || path.length === 0 ? [] : [resolve(path)],
  )
  const leaks = findLeaks(roots, needles)
  for (const leak of leaks)
    process.stderr.write(`control conformance: ${leak.label} appears in ${leak.file}
`)
  if (leaks.length === 0)
    process.stdout.write(`control conformance: no secrets found in ${roots.length} paths
`)
  return leaks.length === 0 ? 0 : 1
}

function missingLiveKeys(cases: readonly LoadedCase[]): ControlCase.Provider[] {
  const needed = new Set(cases.flatMap((spec) => spec.live?.providers ?? []))
  const present = liveKeys()
  return [...needed].filter((provider) => present[provider] === undefined)
}

async function execute(input: {
  readonly packs: readonly Pack.Loaded[]
  readonly cases: readonly LoadedCase[]
  readonly lanes: readonly ControlCase.Lane[]
  readonly cells: readonly string[] | null
  readonly preCommit: boolean
  readonly useCache: boolean
  readonly report?: string
}): Promise<number> {
  const results: Result[] = []
  const stack = await openStack(REPO_ROOT)
  const needles = [
    ...outputNeedles(stack.state),
    ...principalNeedles(
      stack.state,
      input.packs.flatMap((pack) => pack.cases),
    ),
  ]
  const { started } = await runCells(stack, {
    lanes: input.lanes,
    cases: input.cases,
    packs: input.packs,
    cellFilter: input.cells,
    preCommit: input.preCommit,
    useCache: input.useCache,
    liveKeys: input.lanes.includes("live") ? liveKeys() : {},
    onResult: (result) => {
      results.push(result)
      process.stdout.write(`${scrub(formatResult(result), needles)}\n`)
    },
  }).finally(() => writeReport(input.report, results, needles))
  const failed = results.filter(blocking)
  const gaps = results.filter((result) => result.verdict === "known-gap").length
  const skipped = results.filter((result) => result.verdict === "skipped").length
  const passed = results.length - failed.length - gaps - skipped
  process.stdout.write(
    `control conformance: ${passed} passed, ${gaps} known gap(s), ${skipped} skipped, ${failed.length} failed; logs in ${join(stack.dir, "logs")}\n`,
  )
  if (started && input.preCommit) {
    process.stdout.write("control conformance: the local stack is still running; stop it with: bun run controls down\n")
  }
  return failed.length === 0 ? 0 : 1
}

async function preCommit(skipLive: boolean): Promise<number> {
  const packs = loadPacks(REPO_ROOT, CORE_PACK)
  const cells = cellsOf(packs, null)
  const cases = selectAffected(
    packs.flatMap((pack) => pack.cases),
    cells,
    stagedPaths(REPO_ROOT),
  )
  if (cases.length === 0) {
    process.stdout.write("control conformance: no staged change touches a control\n")
    return 0
  }
  const lanes: ControlCase.Lane[] = skipLive ? ["deterministic"] : ["deterministic", "live"]
  const missing = skipLive ? [] : missingLiveKeys(cases)
  if (missing.length > 0) {
    process.stderr.write(
      `control conformance: the live lane needs ${missing.map((provider) => LIVE_KEY_ENV[provider]).join(" and ")}.\n` +
        "Set them, or commit with GUARD_SKIP=controls-live (recorded in the commit message; develop CI runs the live lane where its keys are configured).\n",
    )
    return 1
  }
  process.stdout.write(`control conformance: ${cases.length} case(s) affected by the staged changes\n`)
  return execute({ packs, cases, lanes, cells: null, preCommit: true, useCache: true })
}

const GIT_REF = /^[A-Za-z0-9][A-Za-z0-9._/@^~-]{0,199}$/

function runCommand(values: {
  readonly lane?: string
  readonly cell?: string
  readonly case?: string
  readonly "case-glob"?: string
  readonly area?: string
  readonly "no-live"?: boolean
  readonly "changed-since"?: string
  readonly "no-cache"?: boolean
  readonly report?: string
  readonly shard?: string
}): Promise<number> {
  const packs = loadPacks(REPO_ROOT, CORE_PACK)
  const all = packs.flatMap((pack) => pack.cases)
  const base = values["changed-since"]
  if (base !== undefined && !GIT_REF.test(base)) throw new Error(`--changed-since needs a git ref, not ${base}`)
  const changed = base === undefined ? all : selectAffected(all, cellsOf(packs, null), changedSince(REPO_ROOT, base))
  const filter = {
    ids: listOption(values.case),
    globs: listOption(values["case-glob"]),
    areas: listOption(values.area),
  }
  const unknown = (filter.ids ?? []).filter((id) => !all.some((spec) => spec.id === id))
  if (unknown.length > 0) {
    process.stderr.write(`control conformance: unknown case id(s): ${unknown.join(", ")}\n`)
    return Promise.resolve(1)
  }
  const selected = filterCases(
    changed,
    filter,
    packs.flatMap((pack) => pack.controls),
  )
  if ((filter.ids !== null || filter.globs !== null || filter.areas !== null) && selected.length === 0) {
    process.stderr.write("control conformance: the --case, --case-glob or --area filter selects no case\n")
    return Promise.resolve(1)
  }
  const shard = parseShard(values.shard)
  return execute({
    packs,
    cases: shard === null ? selected : shardCases(selected, shard),
    lanes: lanesFor(values.lane, values["no-live"] === true),
    cells: listOption(values.cell),
    preCommit: false,
    useCache: values["no-cache"] !== true,
    report: values.report,
  })
}

async function main(argv: readonly string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      lane: { type: "string" },
      cell: { type: "string" },
      case: { type: "string" },
      "case-glob": { type: "string" },
      area: { type: "string" },
      "no-live": { type: "boolean", default: false },
      "changed-since": { type: "string" },
      "no-cache": { type: "boolean", default: false },
      report: { type: "string" },
      shard: { type: "string" },
      "skip-live": { type: "boolean", default: false },
    },
  })
  const command = positionals[0]
  const cells = () => cellsOf(loadPacks(REPO_ROOT, CORE_PACK), null)
  if (command === "up") {
    const stack = await openStack(REPO_ROOT)
    await up(stack, cells())
    process.stdout.write(`control conformance stack is up; state in ${stack.dir}\n`)
    return 0
  }
  if (command === "down") {
    await down(await openStack(REPO_ROOT), cells())
    return 0
  }
  if (command === "status") {
    process.stdout.write(`${JSON.stringify(status(await openStack(REPO_ROOT)), null, 2)}\n`)
    return 0
  }
  if (command === "list") {
    for (const pack of loadPacks(REPO_ROOT, CORE_PACK)) {
      for (const spec of pack.cases) {
        const live = spec.live === undefined ? "" : `; live: ${Object.keys(spec.live.cells).join(", ")}`
        process.stdout.write(`${spec.id} (${pack.id}) cells: ${Object.keys(spec.cells).join(", ")}${live}\n`)
      }
    }
    return 0
  }
  if (command === "pre-commit") return preCommit(values["skip-live"] === true)
  if (command === "run") return runCommand(values)
  if (command === "scan-leaks") return scanLeaks(values.report, positionals.slice(1))
  if (command === "coverage") return coverageCommand(values.report)
  process.stderr.write(`${USAGE}\n`)
  return 2
}

if (import.meta.main) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      const needles = outputNeedles(loadState(stateDir(REPO_ROOT)))
      process.stderr.write(`control conformance failed: ${scrub(message, needles)}\n`)
      process.exit(1)
    })
}
