import { spawnSync } from "node:child_process"

const STRIPPED_GIT_ENV: ReadonlySet<string> = new Set([
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_COMMON_DIR",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
  "GIT_PREFIX",
])

export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
const MAX_BUFFER = 1024 * 1024 * 1024

export function guardEnv(extra: Readonly<Record<string, string>> = {}): Record<string, string> {
  const inherited = Object.entries(process.env).filter(
    (entry): entry is [string, string] => entry[1] !== undefined && !STRIPPED_GIT_ENV.has(entry[0]),
  )
  return { ...Object.fromEntries(inherited), GIT_OPTIONAL_LOCKS: "0", ...extra }
}

export type GitResult = { readonly status: number; readonly stdout: Buffer; readonly stderr: string }

export function gitRaw(cwd: string, args: readonly string[], input?: string | Uint8Array): GitResult {
  const result = spawnSync("git", ["-c", "core.quotePath=false", ...args], {
    cwd,
    env: guardEnv(),
    input,
    maxBuffer: MAX_BUFFER,
  })
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? Buffer.alloc(0),
    stderr: (result.stderr ?? Buffer.alloc(0)).toString("utf8"),
  }
}

export function git(cwd: string, args: readonly string[], input?: string): string {
  const result = gitRaw(cwd, args, input)
  if (result.status !== 0) throw new Error(`git ${args[0] ?? ""} failed: ${result.stderr.trim()}`)
  return result.stdout.toString("utf8")
}

export function gitOk(cwd: string, args: readonly string[]): boolean {
  return gitRaw(cwd, args).status === 0
}

export function splitNul(text: string): string[] {
  return text.split("\0").filter((part) => part.length > 0)
}

export function topLevel(cwd: string): string | null {
  const result = gitRaw(cwd, ["rev-parse", "--show-toplevel"])
  return result.status === 0 ? result.stdout.toString("utf8").trim() : null
}

export function hasCommit(cwd: string, rev: string): boolean {
  return gitOk(cwd, ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`])
}

export function resolveCommit(cwd: string, rev: string): string {
  return git(cwd, ["rev-parse", "--verify", `${rev}^{commit}`]).trim()
}

export function parentOf(cwd: string, commit: string): string {
  const parents = git(cwd, ["rev-list", "--parents", "-n", "1", commit]).trim().split(" ")
  return parents[1] ?? EMPTY_TREE
}

export function commitsInRange(cwd: string, base: string, head: string): string[] {
  const range = base === EMPTY_TREE ? [head] : [head, `^${base}`]
  return git(cwd, ["rev-list", "--reverse", "--topo-order", ...range])
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

export function commitsNotOnRemotes(cwd: string, head: string, alsoExclude: readonly string[] = []): string[] {
  const excluded = alsoExclude.map((commit) => `^${commit}`)
  return git(cwd, ["rev-list", "--reverse", "--topo-order", head, ...excluded, "--not", "--remotes"])
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

export function commitMessage(cwd: string, commit: string): string {
  return git(cwd, ["log", "-1", "--format=%B", commit])
}

export function isMergeCommit(cwd: string, commit: string): boolean {
  return git(cwd, ["rev-list", "--parents", "-n", "1", commit]).trim().split(" ").length > 2
}

export function configValue(cwd: string, key: string): string | null {
  const result = gitRaw(cwd, ["config", "--get", key])
  return result.status === 0 ? result.stdout.toString("utf8").trim() : null
}
