import { createWriteStream, existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { gitSafeEnv } from "./tree"

export type StepResult = {
  readonly name: string
  readonly ok: boolean
  readonly skipped: boolean
  readonly durationMs: number
  readonly detail: string
  readonly logFile: string | null
}

export type CommandSpec = {
  readonly name: string
  readonly cwd: string
  readonly argv: readonly string[]
  readonly env?: Record<string, string>
  readonly timeoutMs?: number
}

const DEFAULT_TIMEOUT_MS = 60 * 60 * 1000
const TAIL_LINES = 40

function safeName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 80)
}

function tail(text: string): string {
  return text.split("\n").slice(-TAIL_LINES).join("\n")
}

export function skippedStep(name: string, reason: string): StepResult {
  return { name, ok: true, skipped: true, durationMs: 0, detail: reason, logFile: null }
}

export async function runCommand(spec: CommandSpec, logDir: string): Promise<StepResult> {
  const started = Date.now()
  if (!existsSync(spec.cwd)) {
    return {
      name: spec.name,
      ok: false,
      skipped: false,
      durationMs: 0,
      detail: `missing directory ${spec.cwd}`,
      logFile: null,
    }
  }
  mkdirSync(logDir, { recursive: true })
  const logFile = join(logDir, `${safeName(spec.name)}.log`)
  const log = createWriteStream(logFile)
  log.write(`$ ${spec.argv.join(" ")}\n`)
  const child = Bun.spawn([...spec.argv], {
    cwd: spec.cwd,
    env: gitSafeEnv(spec.env ?? {}),
    stdout: "pipe",
    stderr: "pipe",
  })
  const timer = setTimeout(() => child.kill(), spec.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  const collect = async (stream: ReadableStream<Uint8Array>): Promise<string> => {
    const decoder = new TextDecoder()
    let text = ""
    for await (const chunk of stream) {
      const piece = decoder.decode(chunk, { stream: true })
      log.write(piece)
      text = tail(text + piece)
    }
    return text
  }
  const [out, err] = await Promise.all([collect(child.stdout), collect(child.stderr)])
  const code = await child.exited
  clearTimeout(timer)
  await new Promise<void>((resolve) => log.end(resolve))
  const ok = code === 0
  return {
    name: spec.name,
    ok,
    skipped: false,
    durationMs: Date.now() - started,
    detail: ok ? "" : `exit ${code}\n${tail(`${out}\n${err}`)}`,
    logFile,
  }
}

export async function runSequence(
  specs: readonly CommandSpec[],
  logDir: string,
  onResult: (result: StepResult) => void,
): Promise<StepResult[]> {
  const results: StepResult[] = []
  for (const spec of specs) {
    const result = await runCommand(spec, logDir)
    onResult(result)
    results.push(result)
  }
  return results
}

export function bunTestSpecs(root: string, env: Record<string, string>): CommandSpec[] {
  const scripted = [
    "packages/admin-console-core",
    "packages/platform-core",
    "packages/enterprise-core",
    "packages/util",
    "packages/ui",
    "packages/web-categories",
    "packages/enrollment-conformance",
    "packages/desktop",
    "packages/webui",
    "packages/webdocs",
    "packages/sdk/js",
  ]
  const adminConsole: CommandSpec = {
    name: "bun test packages/admin-console (scoped)",
    cwd: join(root, "packages/admin-console"),
    argv: ["bun", "test", "--isolate", "--path-ignore-patterns", "e2e/**", "src", "scripts", "test"],
    env: { ...env, ADMIN_CONSOLE_DOTENV_DISABLED: "1" },
  }
  const packages = scripted.map((path) => ({
    name: `bun run test ${path}`,
    cwd: join(root, path),
    argv: ["bun", "run", "test"],
    env,
  }))
  const app: CommandSpec = {
    name: "bun run test:unit packages/desktop/ui",
    cwd: join(root, "packages/desktop/ui"),
    argv: ["bun", "run", "test:unit"],
    env,
  }
  const enterpriseFeatureAbsence: CommandSpec = {
    name: "bun test Enterprise feature absence guard",
    cwd: join(root, "scripts"),
    argv: ["bun", "test", "./community/enterprise-feature-absence.test.ts"],
    env,
  }
  return [adminConsole, ...packages, app, enterpriseFeatureAbsence]
}

export type RustTarget = {
  readonly testEnv?: Record<string, string>
  readonly label: string
  readonly dir: string
  readonly featureArgs: readonly string[]
  readonly checkOnly: boolean
  readonly targetSubdir?: string
}

export const COMMUNITY_RUST_TARGETS: readonly RustTarget[] = [
  {
    label: "gateway",
    dir: "packages/gateway",
    featureArgs: [],
    checkOnly: false,
    testEnv: { ELLMGATE_ENV: "development", NODE_ENV: "test" },
  },
  {
    label: "engine",
    dir: "packages/ellmgate-engine",
    featureArgs: [],
    checkOnly: false,
    testEnv: { ELLMGATE_ENV: "development", NODE_ENV: "test", ELLMGATE_ALLOW_LOCAL_HTTP: "true" },
  },
  {
    label: "tui",
    dir: "packages/ellmgate-tui",
    featureArgs: [],
    checkOnly: false,
    testEnv: { ELLMGATE_ENV: "development", NODE_ENV: "test" },
  },
  { label: "platform-log", dir: "packages/platform-log-rs", featureArgs: ["--all-features"], checkOnly: false },
  {
    label: "desktop-oidc",
    dir: "packages/desktop-oidc",
    featureArgs: [],
    checkOnly: false,
    testEnv: { ELLMGATE_ENV: "development", NODE_ENV: "test" },
  },
  { label: "product-version", dir: "packages/product-version-rs", featureArgs: [], checkOnly: false },
  { label: "windows-resource", dir: "packages/windows-resource-rs", featureArgs: [], checkOnly: false },
  { label: "process-self", dir: "packages/process-self-rs", featureArgs: ["--all-features"], checkOnly: false },
  {
    label: "desktop",
    dir: "packages/desktop/src-tauri",
    featureArgs: [],
    checkOnly: true,
    targetSubdir: "desktop-check",
  },
]

function targetDirEnv(baseEnv: Record<string, string>, target: RustTarget): Record<string, string> {
  const base = baseEnv.CARGO_TARGET_DIR
  if (!base || !target.targetSubdir) return {}
  return { CARGO_TARGET_DIR: join(base, target.targetSubdir) }
}

export function rustSpecs(root: string, baseEnv: Record<string, string>): CommandSpec[] {
  return COMMUNITY_RUST_TARGETS.flatMap((target) => {
    const cwd = join(root, target.dir)
    const env = { ...baseEnv, ...targetDirEnv(baseEnv, target) }
    if (target.checkOnly) {
      return [
        { name: `cargo check ${target.label}`, cwd, argv: ["cargo", "check", "--locked", ...target.featureArgs], env },
      ]
    }
    return [
      { name: `cargo build ${target.label}`, cwd, argv: ["cargo", "build", "--locked", ...target.featureArgs], env },
      {
        name: `cargo test ${target.label}`,
        cwd,
        argv: ["cargo", "test", "--locked", ...target.featureArgs],
        env: { ...env, ...target.testEnv },
      },
      {
        name: `cargo clippy ${target.label}`,
        cwd,
        argv: ["cargo", "clippy", "--locked", "--all-targets", ...target.featureArgs, "--", "-D", "warnings"],
        env,
      },
    ]
  })
}

const DESKTOP_SIDECARS = ["ellmgate-engine", "ellmgate-netproxy", "ellmgate-tui"] as const
const WINDOWS_ONLY_SIDECARS = ["ellmgate-sandbox"] as const

function hostTriple(): string | null {
  const result = Bun.spawnSync(["rustc", "-vV"], { stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) return null
  const line = result.stdout
    .toString()
    .split("\n")
    .find((entry) => entry.startsWith("host: "))
  return line ? line.slice("host: ".length).trim() : null
}

export function createDesktopSidecarPlaceholders(root: string): string[] {
  const triple = hostTriple()
  if (!triple) return []
  const windows = triple.includes("windows")
  const names = windows ? [...DESKTOP_SIDECARS, ...WINDOWS_ONLY_SIDECARS] : [...DESKTOP_SIDECARS]
  const dir = join(root, "packages/desktop/src-tauri/sidecars")
  mkdirSync(dir, { recursive: true })
  return names.map((name) => {
    const file = join(dir, `${name}-${triple}${windows ? ".exe" : ""}`)
    if (!existsSync(file)) writeFileSync(file, "")
    return file
  })
}
