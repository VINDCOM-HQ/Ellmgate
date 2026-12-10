import { describe, expect, it } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { License } from "@vindcom/platform-core/schemas/license"

const ROUTES_DIR = join(import.meta.dir, "..", "..", "routes")

const ENTERPRISE_TREES = [
  "/observability",
  "/evals",
  "/account/connections",
  "/account/discord-callback",
] as const

const MAX_SHELL_LINES = 15

const VIEW_HOST = "EnterpriseViewHost"

const GATE_CALLS = ["requireEnterprisePage(", "loadExtensionPage("] as const

const EXTENSION_MOUNT = "/[...enterprisePath]"

const SERVER_LIB_DIR = join(import.meta.dir, "..", "server")

type GateStep = { readonly file: string; readonly fn: string; readonly mustCall: readonly string[] }

const AUTHENTICATING_GATES: Readonly<Record<(typeof GATE_CALLS)[number], readonly GateStep[]>> = {
  "requireEnterprisePage(": [
    {
      file: "enterprise-page.ts",
      fn: "requireEnterprisePage",
      mustCall: ["requireAnyPermission(", "requireLicenseFeature("],
    },
  ],
  "loadExtensionPage(": [
    {
      file: "console-extension-route.ts",
      fn: "loadExtensionPage",
      mustCall: ["requireExtensionViewer(", "requireExtensionLicence("],
    },
    { file: "console-extension-route.ts", fn: "requireExtensionViewer", mustCall: ["requireAuth("] },
    { file: "console-extension-route.ts", fn: "requireExtensionLicence", mustCall: ["refuseEnterpriseFeature("] },
    {
      file: "console-extension-route.ts",
      fn: "runExtensionAction",
      mustCall: ["requireAuth(", "requireLicenseFeature("],
    },
  ],
}

function functionBody(source: string, name: string): string {
  const start = source.indexOf(`export async function ${name}`)
  if (start < 0) return ""
  const next = source.indexOf("\nexport ", start + 1)
  return next < 0 ? source.slice(start) : source.slice(start, next)
}

function missingAuthentication(call: (typeof GATE_CALLS)[number]): string[] {
  return AUTHENTICATING_GATES[call].flatMap(({ file, fn, mustCall }) => {
    const body = functionBody(readFileSync(join(SERVER_LIB_DIR, file), "utf8"), fn)
    return mustCall.filter((required) => !body.includes(required)).map((required) => `${fn} lacks ${required}`)
  })
}

const USER_GATE_CALL = "requireEnterpriseUserPage("

const USER_GATE_PREFIX = "/account/"

const USER_GATE_MISUSE = `+page.server.ts calls the signed-in gate outside ${USER_GATE_PREFIX}`

const NOT_YET_MOVED: ReadonlySet<string> = new Set([
  "/advisor",
  "/audit-trail",
  "/gateway-ops",
  "/identity-provider",
])

type RouteFiles = {
  readonly page: string | null
  readonly server: string | null
}

type ShellFinding = { readonly route: string; readonly problem: string }

function lineCount(source: string): number {
  return source.replace(/\s+$/, "").split(/\r?\n/).length
}

function serverProblems(route: string, server: string | null): string[] {
  if (server === null) return ["+page.server.ts is missing"]
  const usesUserGate = server.includes(USER_GATE_CALL)
  if (usesUserGate && !route.startsWith(USER_GATE_PREFIX)) return [USER_GATE_MISUSE]
  return usesUserGate || GATE_CALLS.some((call) => server.includes(call))
    ? []
    : ["+page.server.ts does not call the Enterprise page gate"]
}

function shellProblems(route: string, files: RouteFiles): string[] {
  const page = files.page ?? ""
  const pageProblems = [
    ...(lineCount(page) > MAX_SHELL_LINES ? [`+page.svelte has more than ${MAX_SHELL_LINES} lines`] : []),
    ...(page.includes(VIEW_HOST) ? [] : [`+page.svelte does not render ${VIEW_HOST}`]),
  ]
  return [...pageProblems, ...serverProblems(route, files.server)]
}

function shellFindings(
  routes: ReadonlyArray<{ readonly route: string; readonly files: RouteFiles }>,
  allowlist: ReadonlySet<string>,
): ShellFinding[] {
  const present = new Set(routes.map((entry) => entry.route))
  const routeFindings = routes.flatMap(({ route, files }) => {
    const problems = shellProblems(route, files)
    if (allowlist.has(route)) {
      return problems.length === 0 ? [{ route, problem: "is a shell now; remove it from the allowlist" }] : []
    }
    return problems.map((problem) => ({ route, problem }))
  })
  const staleFindings = [...allowlist]
    .filter((route) => !present.has(route))
    .map((route) => ({ route, problem: "is allowlisted but no longer exists" }))
  return [...routeFindings, ...staleFindings]
}

function readIfPresent(path: string): string | null {
  return existsSync(path) ? readFileSync(path, "utf8") : null
}

function pageDirectories(dir: string, route: string): Array<{ route: string; dir: string }> {
  if (!existsSync(dir)) return []
  const own = existsSync(join(dir, "+page.svelte")) ? [{ route, dir }] : []
  const children = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => pageDirectories(join(dir, entry.name), `${route}/${entry.name}`))
  return [...own, ...children]
}

function enterpriseRoots(): string[] {
  return [...new Set([...License.ENTERPRISE_NAV_ROUTES.map((entry) => entry.href), ...ENTERPRISE_TREES])]
}

function enterpriseRoutes(): Array<{ route: string; files: RouteFiles }> {
  const seen = new Map<string, string>()
  for (const root of enterpriseRoots()) {
    for (const entry of pageDirectories(join(ROUTES_DIR, ...root.split("/").filter(Boolean)), root)) {
      seen.set(entry.route, entry.dir)
    }
  }
  seen.set(EXTENSION_MOUNT, join(ROUTES_DIR, EXTENSION_MOUNT.slice(1)))
  return [...seen.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([route, dir]) => ({
      route,
      files: { page: readIfPresent(join(dir, "+page.svelte")), server: readIfPresent(join(dir, "+page.server.ts")) },
    }))
}

const SHELL_PAGE = [
  '<script lang="ts">',
  '  import EnterpriseViewHost from "#lib/components/EnterpriseViewHost.svelte"',
  "  let { data } = $props()",
  "</script>",
  '<EnterpriseViewHost view={data.enterpriseView} featureLabel="Shadow AI" props={{ data }} />',
].join("\n")

const SHELL_SERVER = 'export const load = (event) => requireEnterprisePage(event, "shadowAi", ["viewShadowAi"])'

const USER_SHELL_SERVER =
  'export const load = (event) => requireEnterpriseUserPage(event, "botHosts", "Connected accounts")'

describe("Enterprise route shells", () => {
  it("discovers the Enterprise routes from the navigation map and the Enterprise trees", () => {
    const routes = enterpriseRoutes().map((entry) => entry.route)
    expect(routes).toContain(EXTENSION_MOUNT)
    expect(routes).toContain("/shadow-ai")
    expect(routes).toContain("/gateway-ops")
    expect(routes.some((route) => route.startsWith("/observability/"))).toBe(true)
    expect(routes).toContain("/bot-hosts")
    expect(routes).toContain("/account/connections")
    expect(routes).toContain("/account/discord-callback")
  })

  it("keeps every Enterprise page a thin shell over the Enterprise UI, except the routes not moved yet", () => {
    expect(shellFindings(enterpriseRoutes(), NOT_YET_MOVED)).toEqual([])
  })

  it("accepts a shell that renders the view host and calls the gate", () => {
    expect(shellProblems("/shadow-ai", { page: SHELL_PAGE, server: SHELL_SERVER })).toEqual([])
  })

  it("fails a new unlisted Enterprise page that carries its own UI", () => {
    const page = [SHELL_PAGE, ...Array.from({ length: 20 }, (_, index) => `<p>row ${index}</p>`)].join("\n")
    const findings = shellFindings([{ route: "/shadow-ai/new", files: { page, server: null } }], new Set())
    expect(findings).toEqual([
      { route: "/shadow-ai/new", problem: `+page.svelte has more than ${MAX_SHELL_LINES} lines` },
      { route: "/shadow-ai/new", problem: "+page.server.ts is missing" },
    ])
  })

  it("fails a shell whose server load skips the gate", () => {
    expect(shellProblems("/shadow-ai", { page: SHELL_PAGE, server: "export const load = () => ({})" })).toEqual([
      "+page.server.ts does not call the Enterprise page gate",
    ])
  })

  it("fails a page that does not render the view host", () => {
    expect(shellProblems("/shadow-ai", { page: "<p>Enterprise UI</p>", server: SHELL_SERVER })).toEqual([
      `+page.svelte does not render ${VIEW_HOST}`,
    ])
  })

  it("accepts the signed-in gate on an account page", () => {
    expect(shellProblems("/account/connections", { page: SHELL_PAGE, server: USER_SHELL_SERVER })).toEqual([])
  })

  it("rejects the signed-in gate outside the account pages", () => {
    expect(shellProblems("/shadow-ai", { page: SHELL_PAGE, server: USER_SHELL_SERVER })).toEqual([USER_GATE_MISUSE])
    expect(shellProblems("/account", { page: SHELL_PAGE, server: USER_SHELL_SERVER })).toEqual([USER_GATE_MISUSE])
    expect(
      shellProblems("/bot-hosts", {
        page: SHELL_PAGE,
        server: `${SHELL_SERVER}
${USER_SHELL_SERVER}`,
      }),
    ).toEqual([USER_GATE_MISUSE])
  })

  it("counts a loader as a gate only when it authenticates the caller and checks the licence", () => {
    expect(GATE_CALLS.flatMap((call) => missingAuthentication(call))).toEqual([])
  })

  it("does not accept the bare Enterprise module loader as a gate", () => {
    const server = "export const load = () => loadConsoleExtensions()"
    expect(shellProblems("/wiki/overview", { page: SHELL_PAGE, server })).toEqual([
      "+page.server.ts does not call the Enterprise page gate",
    ])
  })

  it("asks for an allowlist entry to be removed once the route is a shell or is gone", () => {
    const findings = shellFindings(
      [{ route: "/advisor", files: { page: SHELL_PAGE, server: SHELL_SERVER } }],
      new Set(["/advisor", "/gone"]),
    )
    expect(findings).toEqual([
      { route: "/advisor", problem: "is a shell now; remove it from the allowlist" },
      { route: "/gone", problem: "is allowlisted but no longer exists" },
    ])
  })
})
