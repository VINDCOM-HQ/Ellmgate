import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { LICENSE_REQUIRED_CODE, isEnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"
import { loadSecurityPolicies } from "#lib/server/enterprise/loaders/security-policies.ts"

export const ROUTES_ROOT = join(import.meta.dir, "..", "..", "src", "routes")

export const ROUTE_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] as const
export type RouteMethod = (typeof ROUTE_METHODS)[number]
export type RouteHandler = (event: never) => Response | Promise<Response>

const UNSAFE: ReadonlySet<RouteMethod> = new Set(["POST", "PUT", "PATCH", "DELETE"])

export const SAMPLE_UUID = "5a000000-0000-4000-8000-00000000005a"
export const SAMPLE_SHA256 = "ab".repeat(32)

const SAMPLE_PARAMS: Readonly<Record<string, string>> = {
  sha256: SAMPLE_SHA256,
  serverName: "github",
  configKey: "instructions",
  name: "build",
  hostname: "workstation-1",
}

export interface SweptRoute {
  readonly file: string
  readonly path: string
  readonly url: string
  readonly params: Readonly<Record<string, string>>
  readonly methods: readonly RouteMethod[]
}

function handlerFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) return handlerFiles(full)
    return name === "+server.ts" ? [full] : []
  })
}

function sampleParam(name: string): string {
  return SAMPLE_PARAMS[name] ?? SAMPLE_UUID
}

function exportedMethods(source: string): RouteMethod[] {
  return ROUTE_METHODS.filter((method) =>
    new RegExp(`export (const|async function|function) ${method}\\b`).test(source),
  )
}

export function sweptRoute(file: string): SweptRoute {
  const segments = relative(ROUTES_ROOT, file).split(sep).slice(0, -1)
  const params = Object.fromEntries(
    segments.flatMap((segment) => {
      const match = /^\[(.+)\]$/.exec(segment)
      return match?.[1] ? [[match[1], sampleParam(match[1])]] : []
    }),
  )
  const concrete = segments.map((segment) => {
    const match = /^\[(.+)\]$/.exec(segment)
    return match?.[1] ? sampleParam(match[1]) : segment
  })
  return {
    file,
    path: `/${segments.join("/")}`,
    url: `http://localhost/${concrete.join("/")}`,
    params,
    methods: exportedMethods(readFileSync(file, "utf8")),
  }
}

export function sweepRoutes(relativeRoot: string, include: (firstSegment: string) => boolean): SweptRoute[] {
  const root = join(ROUTES_ROOT, ...relativeRoot.split("/"))
  return handlerFiles(root)
    .filter((file) => include(relative(root, file).split(sep)[0] ?? ""))
    .map(sweptRoute)
    .sort((a, b) => a.path.localeCompare(b.path))
}

export function startsWithAToL(segment: string): boolean {
  return /^[a-l]/.test(segment)
}

export function isUnsafeMethod(method: RouteMethod): boolean {
  return UNSAFE.has(method)
}

export function concretePathOf(route: SweptRoute): string {
  return new URL(route.url).pathname
}

export interface SweepRequestOptions {
  readonly headers?: Readonly<Record<string, string>>
  readonly body?: string
  readonly params?: Readonly<Record<string, string>>
  readonly query?: string
}

export function sweepEvent(route: SweptRoute, method: RouteMethod, options: SweepRequestOptions = {}) {
  const url = new URL(`${route.url}${options.query ?? ""}`)
  const hasBody = isUnsafeMethod(method) && method !== "DELETE"
  const headers = { ...(hasBody ? { "content-type": "application/json" } : {}), ...(options.headers ?? {}) }
  const request = new Request(url, {
    method,
    headers,
    body: hasBody ? (options.body ?? "{}") : undefined,
  })
  return {
    request,
    url,
    params: options.params ?? route.params,
    locals: {},
    cookies: { get: () => undefined, set: () => undefined, delete: () => undefined, getAll: () => [] },
    getClientAddress: () => "127.0.0.1",
    setHeaders: () => undefined,
    platform: undefined,
    route: { id: route.path },
  } as never
}

export async function loadHandlers(route: SweptRoute): Promise<Array<readonly [RouteMethod, RouteHandler]>> {
  const mod = (await import(route.file)) as Partial<Record<RouteMethod, RouteHandler>>
  return route.methods.flatMap((method) => {
    const handler = mod[method]
    return handler ? [[method, handler] as const] : []
  })
}

export interface SweepOutcome {
  readonly endpoint: string
  readonly status: number
  readonly code: string | null
}

async function errorCode(response: Response): Promise<string | null> {
  try {
    const body = (await response.clone().json()) as { error?: { code?: unknown } }
    return typeof body.error?.code === "string" ? body.error.code : null
  } catch {
    return null
  }
}

export async function sweepOutcomes(
  routes: readonly SweptRoute[],
  options: (route: SweptRoute, method: RouteMethod) => SweepRequestOptions,
): Promise<SweepOutcome[]> {
  const outcomes = await Promise.all(
    routes.map(async (route) => {
      const handlers = await loadHandlers(route)
      return Promise.all(
        handlers.map(async ([method, handler]) => {
          const response = await handler(sweepEvent(route, method, options(route, method)))
          return { endpoint: `${method} ${route.path}`, status: response.status, code: await errorCode(response) }
        }),
      )
    }),
  )
  return outcomes.flat()
}

export async function enterpriseEditionInstalled(): Promise<boolean> {
  try {
    await loadSecurityPolicies()
    return true
  } catch (error) {
    if (isEnterpriseEditionRequired(error)) return false
    throw error
  }
}

export interface EditionAwareExpectation {
  readonly status: number
  readonly editionGated: ReadonlySet<string>
  readonly enterpriseInstalled: boolean
}

export interface ExpectedOutcome {
  readonly status: number
  readonly code?: string
}

export function expectedOutcome(endpoint: string, expectation: EditionAwareExpectation): ExpectedOutcome {
  if (!expectation.enterpriseInstalled && expectation.editionGated.has(endpoint)) {
    return { status: 403, code: LICENSE_REQUIRED_CODE }
  }
  return { status: expectation.status }
}

function matches(outcome: SweepOutcome, expectation: EditionAwareExpectation): boolean {
  const expected = expectedOutcome(outcome.endpoint, expectation)
  if (outcome.status !== expected.status) return false
  return expected.code === undefined || outcome.code === expected.code
}

export function unexpectedOutcomes(
  outcomes: readonly SweepOutcome[],
  expectation: EditionAwareExpectation,
): SweepOutcome[] {
  return outcomes.filter((outcome) => !matches(outcome, expectation))
}

export function unknownGatedEndpoints(outcomes: readonly SweepOutcome[], editionGated: ReadonlySet<string>): string[] {
  const swept = new Set(outcomes.map((outcome) => outcome.endpoint))
  return [...editionGated].filter((endpoint) => !swept.has(endpoint))
}
