import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { type Entry, type EntryKind, newEntries } from "./entries.ts"
import { verifyExceptions } from "./exceptions.ts"
import { parsersFor } from "./pins.ts"
import { describe, isFailure, judge, KINDS, parseExceptions, type ReleaseAgeException } from "./policy.ts"
import { releasedAt, type SourceOptions } from "./sources.ts"

const EXCEPTIONS_FILE = "release-age-exceptions.json"
const MAX_FILE_BYTES = 20_000_000

type Arguments = { base: string | null; kinds: Set<EntryKind> }

function parseArguments(argv: string[]): Arguments {
  let base: string | null = null
  let kinds = new Set<EntryKind>(KINDS)
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index]
    const next = argv[index + 1]
    if (value === "--base" && next) {
      base = next
      index += 1
    } else if (value === "--all") {
      base = null
    } else if (value === "--kinds" && next) {
      kinds = new Set(next.split(",").map(parseKind))
      index += 1
    } else {
      throw new Error(
        `release-age: unknown argument ${value ?? ""}; use --base GIT_REF or --all, optionally --kinds npm,crate`,
      )
    }
  }
  return { base, kinds }
}

function parseKind(kind: string): EntryKind {
  const known = KINDS.find((item) => item === kind)
  if (!known) throw new Error(`release-age: unknown kind ${kind}; use ${KINDS.join(", ")}`)
  return known
}

function git(args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: MAX_FILE_BYTES * 4 })
}

function trackedFiles(ref: string | null): string[] {
  const listing = ref === null ? git(["ls-files", "-z"]) : git(["ls-tree", "-r", "-z", "--name-only", ref])
  return listing.split("\u0000").filter((path) => path.length > 0 && parsersFor(path).length > 0)
}

function readAt(ref: string | null, path: string): string | null {
  if (ref === null) return existsSync(path) ? readFileSync(path, "utf8") : null
  try {
    return git(["show", `${ref}:${path}`])
  } catch {
    return null
  }
}

function collect(ref: string | null, kinds: Set<EntryKind>): Entry[] {
  return trackedFiles(ref).flatMap((path) => {
    const text = readAt(ref, path)
    if (text === null) return []
    return parsersFor(path)
      .flatMap((parse) => parse(path, text))
      .filter((entry) => kinds.has(entry.kind))
  })
}

function loadExceptions(): ReleaseAgeException[] {
  return existsSync(EXCEPTIONS_FILE) ? parseExceptions(readFileSync(EXCEPTIONS_FILE, "utf8")) : []
}

async function main(): Promise<number> {
  const args = parseArguments(process.argv.slice(2))
  const exceptions = loadExceptions()
  const head = collect(null, args.kinds)
  const candidates = args.base === null ? newEntries(head, []) : newEntries(head, collect(args.base, args.kinds))
  const options: SourceOptions = {
    fetcher: (url, init) => fetch(url, init),
    githubToken: process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN,
    pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: new Date(),
  }
  const problems = await verifyExceptions(exceptions, options)
  for (const problem of problems) process.stdout.write(`BAD EXCEPTION ${problem}\n`)
  const usable = problems.length === 0 ? exceptions : []
  let failures = problems.length
  for (const entry of candidates) {
    const date = await releasedAt(entry, options).catch(() => null)
    const verdict = judge(entry, date, options.now, usable)
    if (isFailure(verdict)) failures += 1
    if (verdict.status !== "old_enough") process.stdout.write(`${describe(verdict)}\n`)
  }
  const scope = args.base === null ? "pinned" : `new since ${args.base}`
  process.stdout.write(`release-age: ${candidates.length} ${scope} versions checked, ${failures} failed\n`)
  return failures === 0 ? 0 : 1
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    process.stderr.write(`release-age: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(2)
  },
)
