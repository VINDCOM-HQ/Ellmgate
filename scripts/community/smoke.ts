import { randomBytes, randomUUID } from "node:crypto"
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs"
import { createServer } from "node:net"
import { join } from "node:path"
import type { StepResult } from "./steps"
import { gitSafeEnv } from "./tree"
import { Encryption } from "../../packages/platform-core/src/security/encryption"
import { License } from "../../packages/platform-core/src/schemas/license"
import { createScratchDirSync, removeScratchDirSync } from "../../packages/platform-core/src/testing/scratch-dir"

export const LICENSE_REQUIRED = "license_required"

export const EDITION_REQUIREMENT = "edition"

export const UNCLAIMED_ENTERPRISE_API_SEGMENT = "community-smoke-unclaimed"

export type SmokeConfig = {
  readonly root: string
  readonly cargoTargetDir: string
  readonly databaseUrl: string
  readonly redisUrl: string
  readonly logDir: string
  readonly enterpriseNpmNames: readonly string[]
}

export type ProbeExpectation =
  | { readonly kind: "status"; readonly status: number }
  | { readonly kind: "edition-refusal" }
  | { readonly kind: "licence-refusal" }
  | { readonly kind: "refused-without-session" }
  | { readonly kind: "not-served" }

export type ProbeOutcome = {
  readonly status: number
  readonly code: string | null
  readonly requirement: string | null
}

type Sql = {
  unsafe: (query: string) => Promise<unknown>
  end: () => Promise<void>
  (strings: TemplateStringsArray, ...values: unknown[]): Promise<Array<Record<string, unknown>>>
}

type PostgresFactory = (url: string, options: Record<string, unknown>) => Sql

const SCRATCH_DB = /^ecc_(?:admin|gateway)_[0-9a-f]{12}$/
const SCRATCH_ROLE = /^ecc_app_[0-9a-f]{12}$/
const CONSOLE_EXTENSIONS = ["vector", "pg_textsearch"] as const

export const WEBUI_ENTERPRISE_ROUTES: readonly string[] = ["/wiki"]

export function webuiEnterpriseFeatureKeys(): string[] {
  return License.ENTERPRISE_NAV_ROUTES.filter((route) => WEBUI_ENTERPRISE_ROUTES.includes(route.href)).map(
    (route) => route.feature,
  )
}

function quotedKeyMarker(key: string): RegExp {
  return new RegExp(`["'\`]${key}["'\`]`)
}

const WEBUI_ENTERPRISE_ROUTE_MARKERS: readonly RegExp[] = [
  /\/api\/v1\/wiki\//,
  /\/memory-consent\b/,
  /\/wiki\/:pageSlug\b/,
  /["'`]\/wiki(?=["'`/?#])/,
  ...webuiEnterpriseFeatureKeys().map(quotedKeyMarker),
]
const WEBUI_BUNDLE_EXTENSIONS = [".js", ".css", ".html"] as const
const AGENT_CONFIG_SECTIONS_PROBE = [
  'const { collectEnterpriseAgentConfigSections } = await import("#lib/server/enterprise-agent-config-sections.ts")',
  'const { sections } = await collectEnterpriseAgentConfigSections("00000000-0000-4000-8000-000000000001", () => true)',
  'process.stdout.write(JSON.stringify(Object.keys(sections)) + "\\n")',
].join(";")

export type BundleFile = { readonly path: string; readonly content: string }

export function probePasses(expectation: ProbeExpectation, outcome: ProbeOutcome): boolean {
  if (expectation.kind === "status") return outcome.status === expectation.status
  if (expectation.kind === "edition-refusal")
    return outcome.status === 403 && outcome.code === LICENSE_REQUIRED && outcome.requirement === EDITION_REQUIREMENT
  if (expectation.kind === "licence-refusal")
    return outcome.status === 403 && outcome.requirement !== EDITION_REQUIREMENT
  if (expectation.kind === "not-served") return [401, 403, 404].includes(outcome.status)
  return outcome.status === 401 || outcome.status === 403
}

function carriesEnterpriseMarker(content: string, npmNames: readonly string[]): boolean {
  return (
    npmNames.some((name) => content.includes(name)) ||
    WEBUI_ENTERPRISE_ROUTE_MARKERS.some((marker) => marker.test(content))
  )
}

export function enterpriseMarkersIn(files: readonly BundleFile[], npmNames: readonly string[]): string[] {
  return files.filter((file) => carriesEnterpriseMarker(file.content, npmNames)).map((file) => file.path)
}

export function agentConfigSectionKeys(stdout: string): string[] | null {
  const line = stdout.trim().split(/\r?\n/).at(-1) ?? ""
  try {
    const parsed: unknown = JSON.parse(line)
    return Array.isArray(parsed) && parsed.every((key) => typeof key === "string") ? parsed : null
  } catch {
    return null
  }
}

function bundleFiles(dir: string): BundleFile[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((path) => WEBUI_BUNDLE_EXTENSIONS.some((extension) => path.endsWith(extension)))
    .map((path) => ({ path, content: readFileSync(join(dir, path), "utf8") }))
}

function webuiDistCarriesNoEnterpriseCode(root: string, npmNames: readonly string[]): StepResult {
  const started = Date.now()
  const name = "smoke Community WebUI bundle carries no Enterprise code"
  const dist = join(root, "packages", "webui", "dist")
  if (!existsSync(dist)) return result(name, false, "packages/webui/dist is missing; run the WebUI build", started)
  const hits = enterpriseMarkersIn(bundleFiles(dist), npmNames)
  return result(name, hits.length === 0, hits.length === 0 ? "" : `Enterprise markers in ${hits.join(", ")}`, started)
}

async function agentConfigCarriesNoEnterpriseSection(root: string, logDir: string): Promise<StepResult> {
  const started = Date.now()
  const name = "smoke Community agent bootstrap/config carries no Enterprise extension section"
  const child = Bun.spawn(["bun", "-e", AGENT_CONFIG_SECTIONS_PROBE], {
    cwd: join(root, "packages", "admin-console"),
    env: gitSafeEnv({ ADMIN_CONSOLE_DOTENV_DISABLED: "1", NODE_ENV: "production" }),
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  mkdirSync(logDir, { recursive: true })
  await Bun.write(join(logDir, "agent-config-sections-smoke.log"), `${stdout}${stderr}`)
  const keys = agentConfigSectionKeys(stdout)
  if (code !== 0 || keys === null) {
    return result(name, false, `section probe failed (exit ${code}); see agent-config-sections-smoke.log`, started)
  }
  const ok = keys.length === 0
  return result(name, ok, ok ? "" : `Enterprise sections present: ${keys.join(", ")}`, started)
}

function binary(dir: string, name: string): string {
  return join(dir, "debug", process.platform === "win32" ? `${name}.exe` : name)
}

export function isUsableBinary(path: string): boolean {
  return existsSync(path) && statSync(path).size > 0
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      const port = typeof address === "object" && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

function databaseUrl(base: string, name: string): string {
  const url = new URL(base)
  url.pathname = `/${name}`
  return url.toString()
}

function roleUrl(base: string, name: string, role: string, password: string): string {
  const url = new URL(databaseUrl(base, name))
  url.username = role
  url.password = password
  return url.toString()
}

async function prepareConsoleDatabase(
  postgres: PostgresFactory,
  base: string,
  name: string,
  role: string,
  password: string,
): Promise<void> {
  const admin = postgres(databaseUrl(base, "postgres"), { max: 1, onnotice: () => {} })
  try {
    await admin.unsafe(
      `CREATE ROLE "${role}" LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`,
    )
    await admin.unsafe(`CREATE DATABASE "${name}" OWNER "${role}"`)
  } finally {
    await admin.end()
  }
  const owner = postgres(databaseUrl(base, name), { max: 1, onnotice: () => {} })
  try {
    for (const extension of CONSOLE_EXTENSIONS) {
      await owner.unsafe(`CREATE EXTENSION IF NOT EXISTS ${extension}`).catch(() => undefined)
    }
  } finally {
    await owner.end()
  }
}

async function loadPostgres(root: string): Promise<PostgresFactory> {
  const resolved = Bun.resolveSync("postgres", join(root, "packages", "admin-console"))
  const module = (await import(resolved)) as { default: PostgresFactory }
  return module.default
}

function startProcess(name: string, argv: readonly string[], cwd: string, env: Record<string, string>, logDir: string) {
  mkdirSync(logDir, { recursive: true })
  const log = createWriteStream(join(logDir, `${name}.log`))
  const child = Bun.spawn([...argv], { cwd, env: gitSafeEnv(env), stdout: "pipe", stderr: "pipe" })
  const pump = async (stream: ReadableStream<Uint8Array>) => {
    for await (const chunk of stream) log.write(chunk)
  }
  void Promise.all([pump(child.stdout), pump(child.stderr)]).finally(() => log.end())
  return child
}

async function waitFor(
  child: ReturnType<typeof startProcess>,
  url: string,
  timeoutMs: number,
  certificate?: string,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (child.exitCode === null && Date.now() < deadline) {
    try {
      const response = await fetch(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(Math.min(5000, Math.max(1, deadline - Date.now()))),
        tls: certificate ? { ca: certificate } : undefined,
      })
      await response.body?.cancel()
      if (response.status === 200) return child.exitCode === null
    } catch {
      if (child.exitCode !== null) return false
    }
    await Bun.sleep(Math.max(0, Math.min(1000, deadline - Date.now())))
  }
  return false
}

async function probe(url: string, init: RequestInit): Promise<ProbeOutcome> {
  const response = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(15_000) })
  const body = (await response.json().catch(() => null)) as {
    error?: { code?: unknown; details?: { requirement?: unknown } }
  } | null
  const code = body?.error?.code
  const requirement = body?.error?.details?.requirement
  return {
    status: response.status,
    code: typeof code === "string" ? code : null,
    requirement: typeof requirement === "string" ? requirement : null,
  }
}

function result(name: string, ok: boolean, detail: string, started: number): StepResult {
  return { name, ok, skipped: false, durationMs: Date.now() - started, detail, logFile: null }
}

type SeededTier = "community" | "enterprise"

async function seedDeploymentTenant(sql: Sql, tier: SeededTier, encryptionKey: string): Promise<string> {
  const existing = await sql`SELECT id FROM tenant WHERE is_deployment_tenant = true LIMIT 1`
  const id = typeof existing[0]?.id === "string" ? existing[0].id : randomUUID()
  if (existing.length === 0) {
    const slug = `community-smoke-${id.slice(0, 8)}`
    const auditSigningKeyEnc = await Encryption.encrypt(randomBytes(32).toString("hex"), encryptionKey)
    await sql`
      INSERT INTO tenant (id, name, slug, entra_directory_id, idp_directory_id, is_deployment_tenant, audit_signing_key_enc)
      VALUES (${id}, ${slug}, ${slug}, ${randomUUID()}, ${slug}, true, ${auditSigningKeyEnc})
    `
  }
  await sql`
    UPDATE tenant SET license_tier = ${tier}, license_status = 'active',
      license_key_enc = 'community-smoke-placeholder', last_license_check_at = now()
    WHERE id = ${id}
  `
  return id
}

type Probe = {
  readonly name: string
  readonly url: string
  readonly init: RequestInit
  readonly expect: ProbeExpectation
}

function probeList(base: string, gatewayToken: string, tier: SeededTier): Probe[] {
  const gateway = { authorization: `Bearer ${gatewayToken}`, "content-type": "application/json" }
  const evalsClaim = {
    url: `${base}/internal/v1/gateway/evals/claims`,
    init: { method: "POST", headers: gateway, body: JSON.stringify({ instance_id: "community-smoke" }) },
  }
  const requestLog = {
    url: `${base}/internal/v1/gateway/request-logs`,
    init: {
      method: "POST",
      headers: { ...gateway, "idempotency-key": randomUUID() },
      body: JSON.stringify({
        requestId: randomUUID(),
        provider: "community-smoke",
        model: "community-smoke",
        sourceSurface: "gateway_chat",
        outcome: "ok",
        errorClass: "none",
      }),
    },
  }
  if (tier === "community") {
    return [
      {
        name: "smoke /api/v1/sign-in-settings",
        url: `${base}/api/v1/sign-in-settings`,
        init: {},
        expect: { kind: "status", status: 200 },
      },
      {
        name: "smoke Community licence: evaluations claim gets the licence 403",
        ...evalsClaim,
        expect: { kind: "licence-refusal" },
      },
      {
        name: "smoke Community licence: request-log ingest gets the licence 403",
        ...requestLog,
        expect: { kind: "licence-refusal" },
      },
      {
        name: "smoke bot-hosts API refuses an anonymous caller",
        url: `${base}/api/v1/bot-hosts`,
        init: {},
        expect: { kind: "refused-without-session" },
      },
      {
        name: "smoke an unclaimed Enterprise API path is not served",
        url: `${base}/api/v1/${UNCLAIMED_ENTERPRISE_API_SEGMENT}/probe`,
        init: { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
        expect: { kind: "not-served" },
      },
    ]
  }
  return [
    {
      name: "smoke Enterprise licence: request-log ingest gets the edition refusal",
      ...requestLog,
      expect: { kind: "edition-refusal" },
    },
    {
      name: "smoke Enterprise licence: evaluations claim gets the edition refusal",
      ...evalsClaim,
      expect: { kind: "edition-refusal" },
    },
  ]
}

async function adminConsoleProbes(base: string, gatewayToken: string, tier: SeededTier): Promise<StepResult[]> {
  const outcomes: StepResult[] = []
  for (const entry of probeList(base, gatewayToken, tier)) {
    const started = Date.now()
    const outcome = await probe(entry.url, entry.init).catch(() => ({ status: 0, code: null, requirement: null }))
    outcomes.push(
      result(
        entry.name,
        probePasses(entry.expect, outcome),
        `status ${outcome.status}, code ${outcome.code ?? "none"}`,
        started,
      ),
    )
  }
  return outcomes
}

async function engineRefusesBotSupervisor(config: SmokeConfig): Promise<StepResult> {
  const started = Date.now()
  const engine = binary(config.cargoTargetDir, "ellmgate-engine")
  if (!isUsableBinary(engine))
    return result("smoke engine bot-supervisor refusal", false, "engine binary not built", started)
  try {
    const child = Bun.spawn([engine, "bot-supervisor"], { env: gitSafeEnv(), stdout: "pipe", stderr: "pipe" })
    const timer = setTimeout(() => child.kill(), 30_000)
    const [stderr, code] = await Promise.all([new Response(child.stderr).text(), child.exited])
    clearTimeout(timer)
    const refused = code !== 0 && /Enterprise edition/i.test(stderr)
    return result(
      "smoke engine bot-supervisor refusal",
      refused,
      `exit ${code}: ${stderr.trim().slice(0, 200)}`,
      started,
    )
  } catch (error) {
    return result("smoke engine bot-supervisor refusal", false, `engine did not start: ${String(error)}`, started)
  }
}

async function gatewayHealth(
  config: SmokeConfig,
  adminBase: string,
  gatewayDb: string,
  tokens: { readonly gateway: string; readonly console: string },
  port: number,
): Promise<StepResult> {
  const started = Date.now()
  const gatewayBinary = binary(config.cargoTargetDir, "ellmgate-gateway")
  if (!isUsableBinary(gatewayBinary)) return result("smoke gateway health", false, "gateway binary not built", started)
  const tls = createScratchDirSync("ecc-gateway-tls-")
  let child: ReturnType<typeof startProcess> | undefined
  try {
    const cert = join(tls.path, "cert.pem")
    const key = join(tls.path, "key.pem")
    const generated = Bun.spawnSync({
      cmd: [
        "openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
        "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
        "-addext", "basicConstraints=critical,CA:FALSE", "-keyout", key, "-out", cert,
      ],
      env: gitSafeEnv(),
      stdout: "ignore",
      stderr: "pipe",
      timeout: 10_000,
    })
    if (generated.exitCode !== 0) {
      return result("smoke gateway health", false, `could not generate a test certificate: ${generated.stderr.toString()}`, started)
    }

    child = startProcess(
      "gateway-smoke",
      [gatewayBinary],
      config.root,
      {
        ELLMGATE_ENV: "development",
        NODE_ENV: "test",
        GATEWAY_BIND_ADDR: `127.0.0.1:${port}`,
        GATEWAY_TLS_CERT_FILE: cert,
        GATEWAY_TLS_KEY_FILE: key,
        GATEWAY_DATABASE_URL: gatewayDb,
        GATEWAY_REDIS_URL: config.redisUrl,
        GATEWAY_ADMIN_CONSOLE_URL: adminBase,
        GATEWAY_TO_CONSOLE_TOKEN: tokens.gateway,
        CONSOLE_TO_GATEWAY_TOKEN: tokens.console,
        GATEWAY_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
        GATEWAY_ALLOW_INSECURE_OIDC: "true",
        GATEWAY_ALLOW_UNSIGNED_TRUST: "true",
        GATEWAY_ALLOW_SUPERUSER_DB: "true",
        GATEWAY_LOG_LEVEL: "info",
      },
      config.logDir,
    )
    const healthy = await waitFor(child, `https://127.0.0.1:${port}/health`, 120_000, readFileSync(cert, "utf8"))
    return result("smoke gateway health", healthy, healthy ? "" : "no 200 from /health; see gateway-smoke.log", started)
  } finally {
    child?.kill("SIGKILL")
    await child?.exited
    removeScratchDirSync(tls)
  }
}

export async function runSmoke(config: SmokeConfig): Promise<StepResult[]> {
  const postgres = await loadPostgres(config.root)
  const suffix = randomBytes(6).toString("hex")
  const adminDbName = `ecc_admin_${suffix}`
  const gatewayDbName = `ecc_gateway_${suffix}`
  const consoleRole = `ecc_app_${suffix}`
  const consolePassword = randomBytes(24).toString("hex")
  if (!SCRATCH_DB.test(adminDbName) || !SCRATCH_DB.test(gatewayDbName) || !SCRATCH_ROLE.test(consoleRole)) {
    throw new Error("bad scratch database name")
  }
  const admin = postgres(databaseUrl(config.databaseUrl, "postgres"), { max: 1, onnotice: () => {} })
  const tokens = {
    gateway: randomBytes(32).toString("hex"),
    console: randomBytes(32).toString("hex"),
  }
  const consoleEncryptionKey = randomBytes(32).toString("hex")
  const results: StepResult[] = [
    webuiDistCarriesNoEnterpriseCode(config.root, config.enterpriseNpmNames),
    await agentConfigCarriesNoEnterpriseSection(config.root, config.logDir),
  ]
  let consoleProcess: ReturnType<typeof startProcess> | null = null
  try {
    await prepareConsoleDatabase(postgres, config.databaseUrl, adminDbName, consoleRole, consolePassword)
    await admin.unsafe(`CREATE DATABASE "${gatewayDbName}"`)
    const port = await freePort()
    const gatewayPort = await freePort()
    const base = `http://127.0.0.1:${port}`
    const started = Date.now()
    consoleProcess = startProcess(
      "admin-console-smoke",
      ["bun", "run", "server.js"],
      join(config.root, "packages", "admin-console"),
      {
        DATABASE_URL: roleUrl(config.databaseUrl, adminDbName, consoleRole, consolePassword),
        REDIS_URL: config.redisUrl,
        PORT: String(port),
        HOST: "127.0.0.1",
        ORIGIN: base,
        ADMIN_CONSOLE_URL: base,
        GATEWAY_URL: `https://127.0.0.1:${gatewayPort}`,
        ENCRYPTION_KEY: consoleEncryptionKey,
        GATEWAY_TO_CONSOLE_TOKEN: tokens.gateway,
        CONSOLE_TO_GATEWAY_TOKEN: tokens.console,
        SECURE_COOKIES: "false",
        REQUIRE_REDIS_TLS: "false",
        ADMIN_CONSOLE_DOTENV_DISABLED: "1",
        ELLMGATE_ENV: "development",
        NODE_ENV: "test",
      },
      config.logDir,
    )
    const up = await waitFor(consoleProcess, `${base}/api/v1/sign-in-settings`, 240_000)
    results.push(
      result(
        "smoke admin console boots",
        up,
        up ? "" : "no 200 from /api/v1/sign-in-settings; see admin-console-smoke.log",
        started,
      ),
    )
    if (up) {
      const sql = postgres(databaseUrl(config.databaseUrl, adminDbName), { max: 1, onnotice: () => {} })
      try {
        await seedDeploymentTenant(sql, "community", consoleEncryptionKey)
        results.push(...(await adminConsoleProbes(base, tokens.gateway, "community")))
        await seedDeploymentTenant(sql, "enterprise", consoleEncryptionKey)
        results.push(...(await adminConsoleProbes(base, tokens.gateway, "enterprise")))
      } finally {
        await sql.end()
      }
    }
    results.push(await engineRefusesBotSupervisor(config))
    results.push(await gatewayHealth(config, base, databaseUrl(config.databaseUrl, gatewayDbName), tokens, gatewayPort))
  } finally {
    consoleProcess?.kill()
    await Bun.sleep(1000)
    for (const name of [adminDbName, gatewayDbName]) {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => undefined)
    }
    await admin.unsafe(`DROP ROLE IF EXISTS "${consoleRole}"`).catch(() => undefined)
    await admin.end()
  }
  return results
}
