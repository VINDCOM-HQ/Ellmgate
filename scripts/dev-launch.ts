import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const ENV_LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/

function unquoted(raw: string): string {
  const quote = raw[0]
  if ((quote === '"' || quote === "'") && raw.length >= 2 && raw.endsWith(quote)) return raw.slice(1, -1)
  const hash = raw.search(/\s#/)
  return hash === -1 ? raw : raw.slice(0, hash).trimEnd()
}

export function parseDotenv(text: string): Record<string, string> {
  return Object.fromEntries(
    text
      .split(/\r?\n/)
      .filter((line) => line.trim() !== "" && !line.trimStart().startsWith("#"))
      .map((line) => ENV_LINE.exec(line))
      .filter((match): match is RegExpExecArray => match !== null)
      .map((match) => [match[1], unquoted(match[2])] as const),
  )
}

export function packageEnvironment(
  packageDir: string,
  inherited: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const file = join(packageDir, ".env")
  const fromFile = existsSync(file) ? parseDotenv(readFileSync(file, "utf8")) : {}
  const fromShell = Object.fromEntries(
    Object.entries(inherited).filter((entry): entry is [string, string] => entry[1] !== undefined),
  )
  return { ...fromFile, ...fromShell }
}

export function assertPackageDir(dir: string): string {
  if (!existsSync(join(dir, "package.json"))) {
    throw new Error(`dev-launch must run from a package folder; ${dir} has no package.json`)
  }
  return dir
}

export async function launchWithPackageEnv(packageDir: string, command: readonly string[]): Promise<number> {
  if (command.length === 0) throw new Error("dev-launch needs a command to run")
  const dir = assertPackageDir(packageDir)
  const child = Bun.spawn([...command], {
    cwd: dir,
    env: packageEnvironment(dir, process.env),
    stdio: ["inherit", "inherit", "inherit"],
  })
  return child.exited
}

if (import.meta.main) {
  process.exitCode = await launchWithPackageEnv(process.cwd(), process.argv.slice(2))
}
