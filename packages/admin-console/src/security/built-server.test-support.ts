import { spawn, type ChildProcess } from "node:child_process"
import { randomBytes } from "node:crypto"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { builtinModules } from "node:module"
import { createServer } from "node:net"
import { dirname, join, resolve, sep } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import postgres from "postgres"

export const PACKAGE_ROOT = fileURLToPath(new URL("../..", import.meta.url))
export const BUILD_TIMEOUT_MS = 600_000
export const BOOT_TIMEOUT_MS = 240_000
const LOG_TAIL_CHARS = 6_000
const STRIPPED_ENV_PREFIXES = ["SSO_", "ELLMGATE_SSO_", "GATEWAY_", "IOP_", "E2E_", "PLAYWRIGHT_"]
const STRIPPED_ENV_SUFFIXES = ["_DATABASE_URL", "_REDIS_URL", "_SERVICE_TOKEN"]
const STRIPPED_ENV_KEYS = ["ORIGIN", "PORT", "HOST", "TLS_CERT", "TLS_KEY", "TLS_CA", "POSTGRES_PASSWORD"]

export type CookieMode = "insecure" | "secure"

export type ParsedSetCookie = {
  readonly raw: string
  readonly name: string
  readonly value: string
  readonly attributes: ReadonlyMap<string, string | true>
}

export type BuiltServer = {
  readonly origin: string
  readonly publicOrigin: string
  readonly forwardedProto: "http" | "https"
  readonly mode: CookieMode
  readonly logTail: () => string
  readonly stop: () => Promise<void>
}

export function parseSetCookie(raw: string): ParsedSetCookie {
  const [pair = "", ...parts] = raw.split(";").map((part) => part.trim())
  const separator = pair.indexOf("=")
  const attributes = new Map<string, string | true>()
  for (const part of parts) {
    if (part.length === 0) continue
    const eq = part.indexOf("=")
    if (eq === -1) attributes.set(part.toLowerCase(), true)
    else attributes.set(part.slice(0, eq).toLowerCase(), part.slice(eq + 1))
  }
  return { raw, name: pair.slice(0, separator), value: pair.slice(separator + 1), attributes }
}

export function setCookies(response: Response): readonly ParsedSetCookie[] {
  return response.headers.getSetCookie().map(parseSetCookie)
}

export function cookieNamed(cookies: readonly ParsedSetCookie[], name: string, path?: string): ParsedSetCookie {
  const match = cookies.find(
    (cookie) => cookie.name === name && (path === undefined || cookie.attributes.get("path") === path),
  )
  if (!match) throw new Error(`no Set-Cookie for ${name}${path ? ` on ${path}` : ""}`)
  return match
}

export function redactSecrets(text: string, secrets: readonly string[]): string {
  return secrets
    .filter((secret) => secret.length > 0)
    .reduce((acc, secret) => acc.split(secret).join("<redacted>"), text)
}

export function childEnvironment(overrides: Record<string, string>): Record<string, string> {
  const base: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (STRIPPED_ENV_KEYS.includes(key)) continue
    if (STRIPPED_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))) continue
    if (STRIPPED_ENV_SUFFIXES.some((suffix) => key.endsWith(suffix))) continue
    base[key] = value
  }
  return { ...base, ...overrides }
}

const DOTENV_FREE_ENV = {
  ADMIN_CONSOLE_DOTENV_DISABLED: "1",
  PROTOCOL_HEADER: "X-Forwarded-Proto",
  ADDRESS_HEADER: "X-Forwarded-For",
  XFF_DEPTH: "1",
} as const

const PACKAGE_DOTENV_KEYS: readonly string[] = [
  ...Object.keys(DOTENV_FREE_ENV),
  "HOST_HEADER",
  "PORT_HEADER",
  "BODY_SIZE_LIMIT",
]

function packageDotenvEnvironment(environment: Record<string, string>): Record<string, string> {
  return {
    ...Object.fromEntries(Object.entries(environment).filter(([key]) => !PACKAGE_DOTENV_KEYS.includes(key))),
    NODE_PATH: join(PACKAGE_ROOT, "node_modules"),
  }
}

export async function freePort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const probe = createServer()
    probe.once("error", reject)
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address()
      const port = typeof address === "object" && address ? address.port : 0
      probe.close(() => (port > 0 ? resolve(port) : reject(new Error("no free port"))))
    })
  })
}

function collectOutput(child: ChildProcess): () => string {
  let output = ""
  const append = (chunk: Buffer): void => {
    output = (output + chunk.toString("utf8")).slice(-LOG_TAIL_CHARS * 4)
  }
  child.stdout?.on("data", append)
  child.stderr?.on("data", append)
  return () => output.slice(-LOG_TAIL_CHARS)
}

function waitForExit(child: ChildProcess): Promise<number> {
  return new Promise<number>((resolve) => {
    if (child.exitCode !== null) {
      resolve(child.exitCode)
      return
    }
    child.once("exit", (code) => resolve(code ?? 1))
  })
}

export async function buildProductionBundle(secrets: readonly string[]): Promise<void> {
  const child = spawn("bun", ["run", "build"], {
    cwd: PACKAGE_ROOT,
    env: childEnvironment({ ADMIN_CONSOLE_DOTENV_DISABLED: "1", NODE_ENV: "production" }),
    stdio: ["ignore", "pipe", "pipe"],
  })
  const tail = collectOutput(child)
  const code = await waitForExit(child)
  if (code !== 0 || !existsSync(join(PACKAGE_ROOT, "build", "handler.js"))) {
    throw new Error(`vite build failed with exit ${code}\n${redactSecrets(tail(), secrets)}`)
  }
}

async function waitForHealth(origin: string, child: ChildProcess, deadline: number): Promise<void> {
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server.js exited early with ${child.exitCode}`)
    try {
      const response = await fetch(`${origin}/health`, { redirect: "manual" })
      if (response.status === 200) return
    } catch {
      await sleep(500)
      continue
    }
    await sleep(500)
  }
  throw new Error("server.js did not report healthy in time")
}

export async function startBuiltServer(input: {
  readonly mode: CookieMode
  readonly databaseUrl: string
  readonly redisUrl: string
  readonly encryptionKey: string
  readonly secrets: readonly string[]
  readonly extraEnv?: Readonly<Record<string, string>>
  readonly appRoot?: string
  readonly cwd?: string
  readonly packageDotenv?: boolean
}): Promise<BuiltServer> {
  const port = await freePort()
  const origin = `http://127.0.0.1:${port}`
  const forwardedProto = input.mode === "secure" ? "https" : "http"
  const publicOrigin = `${forwardedProto}://127.0.0.1:${port}`
  const common = {
    NODE_ENV: "test",
    ELLMGATE_ENV: "development",
    HOST: "127.0.0.1",
    PORT: String(port),
    DATABASE_URL: input.databaseUrl,
    REDIS_URL: input.redisUrl,
    REQUIRE_REDIS_TLS: "false",
    SECURE_COOKIES: input.mode === "secure" ? "true" : "false",
    ENCRYPTION_KEY: input.encryptionKey,
    ADMIN_CONSOLE_URL: publicOrigin,
    GATEWAY_URL: "https://127.0.0.1:8787",
    LOG_LEVEL: "warn",
  }
  const appRoot = input.appRoot ?? PACKAGE_ROOT
  const environment = input.packageDotenv
    ? { ...packageDotenvEnvironment(childEnvironment(common)), ...input.extraEnv }
    : childEnvironment({ ...DOTENV_FREE_ENV, ...common, ...input.extraEnv })
  const args = input.packageDotenv ? ["--no-install", join(appRoot, "server.js")] : ["--no-env-file", "server.js"]
  const child = spawn("bun", args, {
    cwd: input.cwd ?? appRoot,
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
  })
  const tail = collectOutput(child)
  const logTail = (): string => redactSecrets(tail(), input.secrets)
  const stop = async (): Promise<void> => {
    if (child.exitCode !== null) return
    child.kill()
    await waitForExit(child)
  }
  try {
    await waitForHealth(origin, child, Date.now() + BOOT_TIMEOUT_MS)
  } catch (error) {
    await stop()
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${logTail()}`)
  }
  return { origin, publicOrigin, forwardedProto, mode: input.mode, logTail, stop }
}

export function randomClientAddress(): string {
  const bytes = randomBytes(3)
  return `10.${bytes[0]}.${bytes[1]}.${Math.max(1, bytes[2] ?? 1)}`
}

export function randomEncryptionKey(): string {
  return randomBytes(32).toString("hex")
}

export type AppRole = {
  readonly url: string
  readonly password: string
  readonly drop: () => Promise<void>
}

const APP_ROLE_NAME = /^admin_console_test_role_[0-9a-f]{12}$/

export async function provisionAppRole(input: {
  readonly scratchUrl: string
  readonly scratchSql: postgres.Sql
}): Promise<AppRole> {
  const role = `admin_console_test_role_${randomBytes(6).toString("hex")}`
  if (!APP_ROLE_NAME.test(role)) throw new Error("bad role name")
  const password = randomBytes(24).toString("hex")
  const scratch = new URL(input.scratchUrl)
  const database = scratch.pathname.slice(1)
  await input.scratchSql.unsafe(`CREATE ROLE "${role}" LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${password}'`)
  await input.scratchSql.unsafe(`ALTER DATABASE "${database}" OWNER TO "${role}"`)
  await input.scratchSql.unsafe(`ALTER SCHEMA public OWNER TO "${role}"`)
  await input.scratchSql.unsafe(`CREATE EXTENSION IF NOT EXISTS vector`)
  const url = new URL(input.scratchUrl)
  url.username = role
  url.password = password
  const admin = new URL(input.scratchUrl)
  admin.pathname = "/postgres"
  const drop = async (): Promise<void> => {
    const dropper = postgres(admin.toString(), { max: 1, onnotice: () => {} })
    try {
      await dropper.unsafe(`DROP ROLE IF EXISTS "${role}"`)
    } finally {
      await dropper.end()
    }
  }
  return { url: url.toString(), password, drop }
}

const BARE_IMPORT =
  /^\s*(?:import|export)\s+(?:[^'";]*?\sfrom\s+)?["']([^"'./][^"']*)["']|\bimport\(\s*["']([^"'./$][^"'$]*)["']\s*\)/gm
const BUILTIN = new Set(builtinModules)

function packageName(specifier: string): string {
  const parts = specifier.split("/")
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? specifier)
}

function sourceWithoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")
}

export function externalPackages(text: string): readonly string[] {
  const found = [...sourceWithoutComments(text).matchAll(BARE_IMPORT)]
    .map((match) => match[1] ?? match[2] ?? "")
    .filter((specifier) => specifier.length > 0 && !specifier.startsWith("node:") && !BUILTIN.has(specifier))
    .map(packageName)
  return [...new Set(found)].sort()
}

function javascriptFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === "client" ? [] : javascriptFiles(path)
    return path.endsWith(".js") ? [path] : []
  })
}

function relativeImports(text: string): readonly string[] {
  return [...sourceWithoutComments(text).matchAll(/^\s*import\s+(?:[^'";]*?\sfrom\s+)?["'](\.[^"']+)["']/gm)].map(
    (match) => match[1] ?? "",
  )
}

function serverScriptGraph(entry: string, seen: ReadonlySet<string> = new Set()): ReadonlySet<string> {
  if (seen.has(entry) || entry.includes(`${sep}build${sep}`)) return seen
  const next = new Set([...seen, entry])
  return relativeImports(readFileSync(entry, "utf8")).reduce<ReadonlySet<string>>((acc, specifier) => {
    const base = resolve(dirname(entry), specifier)
    const file = [base, `${base}.ts`, `${base}.js`, `${base}.mjs`].find(
      (candidate) => existsSync(candidate) && statSync(candidate).isFile(),
    )
    return file ? serverScriptGraph(file, acc) : acc
  }, next)
}

export function runtimeImports(): readonly string[] {
  const buildFiles = javascriptFiles(join(PACKAGE_ROOT, "build"))
  const scripts = [...serverScriptGraph(join(PACKAGE_ROOT, "server.js"))]
  const all = [...buildFiles, ...scripts].flatMap((file) => externalPackages(readFileSync(file, "utf8")))
  return [...new Set(all)].sort()
}

export function declaredRuntimeDependencies(): readonly string[] {
  const pkg = JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>
  }
  return Object.keys(pkg.dependencies ?? {}).sort()
}
