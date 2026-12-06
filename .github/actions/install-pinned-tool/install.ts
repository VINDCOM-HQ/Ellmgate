import { appendFileSync, chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { basename, join } from "node:path"
import { resolvePinnedTool, verifyDigest, type PinnedTool } from "./pinned-tool.ts"

type Options = {
  readonly tool: string
  readonly platform: string
  readonly lock: string
  readonly dest: string
}

function readOption(argv: readonly string[], flag: string, fallback?: string): string {
  const index = argv.indexOf(flag)
  const value = index === -1 ? fallback : argv[index + 1]
  if (value === undefined || value === "" || value.startsWith("--")) {
    throw new Error(`missing ${flag}`)
  }
  return value
}

function parseOptions(argv: readonly string[]): Options {
  return {
    tool: readOption(argv, "--tool"),
    platform: readOption(argv, "--platform", "linux-x64"),
    lock: readOption(argv, "--lock", "tools.lock.json"),
    dest: readOption(argv, "--dest"),
  }
}

async function download(url: string): Promise<Uint8Array> {
  const response = await fetch(url, { redirect: "follow" })
  if (!response.ok) throw new Error(`download failed with HTTP ${response.status}`)
  return new Uint8Array(await response.arrayBuffer())
}

function run(command: readonly string[], cwd: string): void {
  const result = Bun.spawnSync([...command], { cwd, stdout: "inherit", stderr: "inherit" })
  if (result.exitCode !== 0) throw new Error(`${command[0]} exited with ${result.exitCode}`)
}

function extract(tool: PinnedTool, archive: string, work: string): string {
  const { archive: kind, member } = tool.asset
  if (kind === "none") return archive
  if (kind === "tar.gz") run(["tar", "-xzf", basename(archive), "--no-same-owner", member], work)
  if (kind === "zip") run(["unzip", "-q", "-o", basename(archive), member], work)
  return join(work, member)
}

async function install(options: Options): Promise<string> {
  const lock: unknown = JSON.parse(readFileSync(options.lock, "utf8"))
  const tool = resolvePinnedTool(lock, options.tool, options.platform)
  const bytes = await download(tool.asset.url)
  verifyDigest(bytes, tool.asset.sha256)
  const work = mkdtempSync(join(options.dest, `.${tool.name}-`))
  try {
    const archive = join(work, "download")
    await Bun.write(archive, bytes)
    const extracted = extract(tool, archive, work)
    if (tool.asset.binarySha256 !== undefined) {
      verifyDigest(new Uint8Array(await Bun.file(extracted).arrayBuffer()), tool.asset.binarySha256)
    }
    const target = join(options.dest, basename(tool.asset.member))
    copyFileSync(extracted, target)
    chmodSync(target, 0o755)
    return target
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2))
  mkdirSync(options.dest, { recursive: true })
  const target = await install(options)
  if (process.env.GITHUB_PATH) appendFileSync(process.env.GITHUB_PATH, `${options.dest}\n`)
  process.stdout.write(`installed ${options.tool} at ${target}\n`)
}

try {
  await main()
} catch (error) {
  process.stderr.write(`install-pinned-tool: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
}
