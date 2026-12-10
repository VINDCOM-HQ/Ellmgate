import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { actArguments, eventPayload, githubRepository, type GithubRepository, type Revision } from "./act-plan.ts"
import {
  acquireRunLock,
  git,
  prepareCheckout,
  prepareRuntime,
  resetCheckout,
  workRoot,
  type Runtime,
} from "./environment.ts"
import { failed, jobResults, progressLine, type JobResult } from "./results.ts"
import { EVENTS, selectWorkflows, type EventName } from "./triggers.ts"

type Options = {
  readonly event: EventName
  readonly base: string
  readonly head: string
  readonly target: string | null
  readonly workflows: readonly string[]
  readonly skip: readonly string[]
  readonly all: boolean
  readonly list: boolean
  readonly job: string | null
  readonly githubToken: boolean
  readonly act: string | null
}

type WorkflowRun = { readonly workflow: string; readonly results: readonly JobResult[]; readonly exitCode: number }

const USAGE =
  "usage: bun run ci:local [--event pull_request|push] [--base REF] [--head REF] [--target BRANCH] [--workflow FILE]... [--skip FILE]... [--all] [--list] [--job ID] [--github-token] [--act PATH]"

const VALUE_FLAGS = new Set(["--event", "--base", "--head", "--target", "--workflow", "--skip", "--job", "--act"])
const SWITCHES = new Set(["--all", "--list", "--github-token"])

function parseEvent(value: string): EventName {
  const event = EVENTS.find((name) => name === value)
  if (!event) throw new Error(`unknown event ${value}\n${USAGE}`)
  return event
}

function readFlags(argv: readonly string[]): { values: Map<string, string[]>; switches: Set<string> } {
  const values = new Map<string, string[]>()
  const switches = new Set<string>()
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index] ?? ""
    if (SWITCHES.has(flag)) {
      switches.add(flag)
      continue
    }
    const value = argv[index + 1]
    if (!VALUE_FLAGS.has(flag)) throw new Error(`unknown argument ${flag}\n${USAGE}`)
    if (value === undefined || value.startsWith("--")) throw new Error(`${flag} needs a value\n${USAGE}`)
    values.set(flag, [...(values.get(flag) ?? []), value])
    index += 1
  }
  return { values, switches }
}

function parseOptions(argv: readonly string[]): Options {
  const { values, switches } = readFlags(argv)
  const last = (flag: string) => values.get(flag)?.at(-1) ?? null
  return {
    event: parseEvent(last("--event") ?? "pull_request"),
    base: last("--base") ?? "origin/develop",
    head: last("--head") ?? "HEAD",
    target: last("--target"),
    workflows: values.get("--workflow") ?? [],
    skip: values.get("--skip") ?? [],
    all: switches.has("--all"),
    list: switches.has("--list"),
    job: last("--job"),
    githubToken: switches.has("--github-token"),
    act: last("--act"),
  }
}

function readWorkflows(repo: string, sha: string): { file: string; text: string }[] {
  return git(repo, ["ls-tree", "--name-only", `${sha}:.github/workflows`])
    .split("\n")
    .filter((name) => /\.ya?ml$/.test(name))
    .sort()
    .map((name) => {
      const file = `.github/workflows/${name}`
      return { file, text: git(repo, ["show", `${sha}:${file}`]) }
    })
}

const TOKEN_VARIABLE = "ELLMGATE_CI_LOCAL_TOKEN"

function githubToken(): string {
  const token = process.env[TOKEN_VARIABLE]?.trim() ?? ""
  if (token === "") {
    throw new Error(
      `--github-token needs ${TOKEN_VARIABLE}: a fine-grained token limited to this repository with read-only Contents and Metadata`,
    )
  }
  return token
}

async function streamLines(stream: ReadableStream<Uint8Array>, onLine: (line: string) => void): Promise<void> {
  const decoder = new TextDecoder()
  let pending = ""
  for await (const chunk of stream) {
    const parts = (pending + decoder.decode(chunk, { stream: true })).split(/\r?\n/)
    pending = parts.pop() ?? ""
    parts.forEach(onLine)
  }
  if (pending !== "") onLine(pending)
}

type RunContext = {
  readonly runtime: Runtime
  readonly runDir: string
  readonly options: Options
  readonly env: Record<string, string>
  readonly sha: string
}

async function runWorkflow(context: RunContext, workflow: string): Promise<WorkflowRun> {
  const { runtime, runDir, options } = context
  resetCheckout(runtime.checkout, context.sha)
  const log = join(runDir, `${workflow.replace(/^.*\//, "").replace(/\.ya?ml$/, "")}.log`)
  const args = actArguments({
    workflowFile: workflow,
    event: options.event,
    eventPath: runtime.path(join(runDir, "event.json")),
    artifactDir: runtime.path(join(runDir, "artifacts")),
    runnerImages: runtime.runnerImages,
    job: options.job ?? undefined,
    withGithubToken: options.githubToken,
  })
  process.stdout.write(`\n== ${workflow}\n`)
  const lines: string[] = []
  const onLine = (line: string) => {
    lines.push(line)
    appendFileSync(log, `${line}\n`)
    const progress = progressLine(line)
    if (progress) process.stdout.write(`   ${progress}\n`)
  }
  const child = Bun.spawn(runtime.launch(args), {
    cwd: runtime.checkout,
    env: context.env,
    stdout: "pipe",
    stderr: "pipe",
  })
  await Promise.all([streamLines(child.stdout, onLine), streamLines(child.stderr, onLine)])
  const exitCode = await child.exited
  return { workflow, results: jobResults(lines), exitCode }
}

function summarise(runs: readonly WorkflowRun[], runDir: string): boolean {
  process.stdout.write(`\nResults (logs in ${runDir})\n`)
  for (const run of runs) {
    const fallback = [{ job: "(no job result)", outcome: run.exitCode === 0 ? "success" : "failure" }]
    const jobs = run.results.length === 0 ? fallback : run.results
    for (const job of jobs) process.stdout.write(`  ${job.outcome.padEnd(8)} ${run.workflow} :: ${job.job}\n`)
  }
  return runs.some((run) => failed(run.results) || (run.results.length === 0 && run.exitCode !== 0))
}

function revision(repo: string, ref: string, branch: string): Revision {
  return { branch, sha: git(repo, ["rev-parse", "--verify", `${ref}^0`]) }
}

function headBranch(repo: string, head: string): string {
  const result = Bun.spawnSync(["git", "rev-parse", "--abbrev-ref", head], {
    cwd: repo,
    stdout: "pipe",
    stderr: "pipe",
  })
  const name = result.stdout.toString().trim()
  return name === "" || name === "HEAD" ? "local" : name
}

function chooseWorkflows(
  options: Options,
  workflows: readonly { file: string; text: string }[],
  branch: string,
  changedFiles: readonly string[],
): string[] {
  const skipped = (workflow: string) => options.skip.some((name) => workflow === name || workflow.endsWith(`/${name}`))
  const candidates =
    options.workflows.length > 0
      ? [...options.workflows]
      : options.all
        ? workflows.map((workflow) => workflow.file)
        : selectWorkflows(workflows, { event: options.event, branch, changedFiles })
  return candidates.filter((workflow) => !skipped(workflow))
}

function jobEnvironment(withToken: boolean): Record<string, string> {
  const inherited = Object.entries(process.env).filter(
    (entry): entry is [string, string] => entry[1] !== undefined && entry[0] !== TOKEN_VARIABLE,
  )
  return Object.fromEntries(withToken ? [...inherited, ["GITHUB_TOKEN", githubToken()]] : inherited)
}

function originRepository(repo: string): GithubRepository {
  const repository = githubRepository(git(repo, ["remote", "get-url", "origin"]))
  if (!repository) throw new Error("origin must be a github.com repository")
  return repository
}

async function main(): Promise<boolean> {
  const options = parseOptions(process.argv.slice(2))
  const repo = git(process.cwd(), ["rev-parse", "--show-toplevel"])
  const repository = originRepository(repo)
  const target = options.target ?? options.base.replace(/^origin\//, "")
  const base = revision(repo, options.base, target)
  const head = revision(repo, options.head, headBranch(repo, options.head))
  const changedFiles = git(repo, ["diff", "--name-only", `${base.sha}...${head.sha}`])
    .split("\n")
    .filter(Boolean)
  const branch = options.event === "pull_request" ? target : head.branch
  const selected = chooseWorkflows(options, readWorkflows(repo, head.sha), branch, changedFiles)
  process.stdout.write(
    `${changedFiles.length} changed file(s) ${base.sha.slice(0, 8)}...${head.sha.slice(0, 8)}; ${options.event} into ${branch}\n`,
  )
  selected.forEach((workflow) => process.stdout.write(`  ${workflow}\n`))
  if (options.list || selected.length === 0) return false
  const root = workRoot()
  const release = acquireRunLock(root)
  try {
    const checkout = prepareCheckout(repo, root, head.sha, repository)
    const runtime = await prepareRuntime(root, checkout, options.act, options.githubToken)
    const runDir = join(root, "runs", new Date().toISOString().replace(/[:.]/g, "-"))
    mkdirSync(join(runDir, "artifacts"), { recursive: true })
    writeFileSync(join(runDir, "event.json"), JSON.stringify(eventPayload(options.event, base, head, repository)))
    const context = { runtime, runDir, options, env: jobEnvironment(options.githubToken), sha: head.sha }
    const runs: WorkflowRun[] = []
    for (const workflow of selected) runs.push(await runWorkflow(context, workflow))
    return summarise(runs, runDir)
  } finally {
    release()
  }
}

try {
  if (await main()) process.exit(1)
} catch (error) {
  process.stderr.write(`ci-local: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
}
