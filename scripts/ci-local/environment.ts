import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs"
import { homedir } from "node:os"
import { join, posix, resolve, win32 } from "node:path"
import { resolvePinnedTool, verifyDigest } from "../../.github/actions/install-pinned-tool/pinned-tool.ts"
import {
  BASE_IMAGES,
  containerLauncher,
  dockerDesktopPath,
  type GithubRepository,
  githubRemote,
  runnerDockerfile,
  runnerImageTag,
  type UbuntuRelease,
} from "./act-plan.ts"

export const TOOLING = resolve(import.meta.dir, "..", "..")

export type Runtime = {
  readonly root: string
  readonly checkout: string
  readonly runnerImages: Readonly<Record<UbuntuRelease, string>>
  readonly launch: (args: readonly string[]) => string[]
  readonly path: (hostPath: string) => string
}

function run(command: readonly string[], cwd: string, quiet = true): string {
  const result = Bun.spawnSync([...command], {
    cwd,
    stdout: quiet ? "pipe" : "inherit",
    stderr: quiet ? "pipe" : "inherit",
  })
  if (result.exitCode !== 0) {
    const detail = quiet ? `: ${result.stderr.toString().trim()}` : ""
    throw new Error(`${command.slice(0, 3).join(" ")} failed${detail}`)
  }
  return quiet ? result.stdout.toString().trim() : ""
}

export function git(cwd: string, args: readonly string[]): string {
  return run(["git", ...args], cwd)
}

export function defaultWorkRoot(
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
  home: string,
): string {
  if (platform === "win32")
    return win32.join(env.LOCALAPPDATA ?? win32.join(home, "AppData", "Local"), "ellmgate-ci-local")
  return posix.join(env.XDG_CACHE_HOME ?? posix.join(home, ".cache"), "ellmgate-ci-local")
}

export function privateFolderProblem(mode: number, owner: number, user: number): string | null {
  if (owner !== user) return "is owned by another account"
  if ((mode & 0o077) !== 0) return "is readable or writable by other accounts; use mode 0700"
  return null
}

function requirePrivateFolder(root: string): void {
  if (process.platform === "win32" || typeof process.getuid !== "function") return
  const stat = statSync(root)
  const problem = privateFolderProblem(stat.mode, stat.uid, process.getuid())
  if (problem) throw new Error(`the local CI work folder ${root} ${problem}`)
}

export function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM"
  }
}

function createLock(path: string): boolean {
  try {
    const handle = openSync(path, "wx")
    writeSync(handle, String(process.pid))
    closeSync(handle)
    return true
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") return false
    throw error
  }
}

export function acquireRunLock(root: string): () => void {
  const path = join(root, "run.lock")
  if (!createLock(path)) {
    const holder = Number.parseInt(readFileSync(path, "utf8").trim(), 10)
    if (processAlive(holder)) throw new Error(`another ci:local run (process ${holder}) is using ${root}`)
    unlinkSync(path)
    if (!createLock(path)) throw new Error(`another ci:local run took ${root} first`)
  }
  return () => unlinkSync(path)
}

export function workRoot(): string {
  const root = resolve(process.env.ELLMGATE_CI_LOCAL_DIR ?? defaultWorkRoot(process.platform, process.env, homedir()))
  mkdirSync(root, { recursive: true, mode: 0o700 })
  requirePrivateFolder(root)
  return root
}

export function prepareCheckout(repo: string, root: string, sha: string, repository: GithubRepository): string {
  const checkout = join(root, "checkout")
  if (!existsSync(join(checkout, ".git"))) {
    git(root, ["clone", "--no-local", "--quiet", "--no-checkout", repo, checkout])
  }
  git(checkout, ["remote", "set-url", "origin", githubRemote(repository)])
  git(checkout, ["fetch", "--quiet", "--no-tags", repo, sha])
  resetCheckout(checkout, sha)
  return checkout
}

export function resetCheckout(checkout: string, sha: string): void {
  git(checkout, ["checkout", "--quiet", "--force", "--detach", sha])
  git(checkout, ["clean", "-ffdxq"])
}

function platformKey(platform: NodeJS.Platform): string {
  return `${platform}-${process.arch}`
}

async function verifiedAct(root: string, platform: string, explicit: string | null): Promise<string> {
  const lock: unknown = JSON.parse(readFileSync(join(TOOLING, "tools.lock.json"), "utf8"))
  const tool = resolvePinnedTool(lock, "act", platform)
  const dest = join(root, "tools", platform)
  const binary = explicit ?? join(dest, tool.asset.member)
  if (!existsSync(binary)) installAct(platform, dest)
  const expected = tool.asset.binarySha256
  if (expected === undefined) throw new Error("tools.lock.json has no binarySha256 for act")
  verifyDigest(new Uint8Array(await Bun.file(binary).arrayBuffer()), expected)
  return binary
}

function installAct(platform: string, dest: string): void {
  mkdirSync(dest, { recursive: true })
  const installer = join(TOOLING, ".github", "actions", "install-pinned-tool", "install.ts")
  run(
    ["bun", installer, "--tool", "act", "--platform", platform, "--lock", "tools.lock.json", "--dest", dest],
    TOOLING,
    false,
  )
}

function imagePresent(tag: string): boolean {
  return Bun.spawnSync(["docker", "image", "inspect", tag], { stdout: "ignore", stderr: "ignore" }).exitCode === 0
}

function ensureRunnerImage(root: string, release: UbuntuRelease): string {
  const dockerfile = runnerDockerfile(release)
  const tag = runnerImageTag(dockerfile)
  if (imagePresent(tag)) return tag
  const context = join(root, "runner", release)
  mkdirSync(context, { recursive: true })
  writeFileSync(join(context, "Dockerfile"), dockerfile)
  process.stdout.write(`building runner image ${tag} for Ubuntu ${release}
`)
  run(["docker", "build", "-t", tag, context], context, false)
  return tag
}

function buildRunnerImages(root: string): Record<UbuntuRelease, string> {
  return { "24.04": ensureRunnerImage(root, "24.04"), "22.04": ensureRunnerImage(root, "22.04") }
}

export async function prepareRuntime(
  root: string,
  checkout: string,
  explicitAct: string | null,
  withGithubToken: boolean,
): Promise<Runtime> {
  const runnerImages = buildRunnerImages(root)
  if (process.platform !== "win32") {
    const act = await verifiedAct(root, platformKey(process.platform), explicitAct)
    return { root, checkout, runnerImages, launch: (args) => [act, ...args], path: (hostPath) => hostPath }
  }
  const act = await verifiedAct(root, "linux-x64", null)
  const vmRoot = dockerDesktopPath(root)
  const path = (hostPath: string) => dockerDesktopPath(resolve(hostPath))
  mkdirSync(join(root, "act-home"), { recursive: true })
  const launcher = { vmRoot, image: runnerImages["24.04"], act: path(act), cwd: path(checkout), withGithubToken }
  return { root, checkout, runnerImages, launch: (args) => containerLauncher(launcher, args), path }
}
