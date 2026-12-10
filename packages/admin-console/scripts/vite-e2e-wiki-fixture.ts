import type { IncomingMessage } from "node:http"
import type { Plugin, ViteDevServer } from "vite"
import { z } from "zod"

export const WIKI_FIXTURE_PATH = "/__e2e/wiki-fixture"
export const WIKI_FIXTURE_SESSIONS_PATH = `${WIKI_FIXTURE_PATH}/sessions`

const FIXTURE_FLAG = "E2E_WIKI_FIXTURE"
const FIXTURE_MODULE = "/src/lib/server/e2e-wiki-fixture.ts"
const MAX_BODY_BYTES = 1024

const Role = z.enum(["community", "enterprise"])
export type WikiFixtureRole = z.infer<typeof Role>

const MAX_WORKER = 63

const MintRequest = z.strictObject({
  role: Role,
  worker: z.number().int().min(0).max(MAX_WORKER).optional(),
  withAiAdministrator: z.boolean().optional(),
})
export type WikiFixtureMintRequest = z.infer<typeof MintRequest>

const MintedSession = z.strictObject({
  sessionId: z.string(),
  csrfToken: z.string(),
  tenantId: z.string(),
  role: Role,
  enterprise: z.boolean(),
})
type MintedSession = z.infer<typeof MintedSession>

export interface WikiFixtureDeps {
  readonly enabled: () => Promise<boolean>
  readonly mint: (request: WikiFixtureMintRequest) => Promise<MintedSession>
}

export interface WikiFixtureRequest {
  readonly method: string
  readonly path: string
  readonly readBody: () => Promise<string>
}

export interface WikiFixtureReply {
  readonly status: number
  readonly body: unknown
}

function refusal(status: number, code: string, message: string): WikiFixtureReply {
  return { status, body: { error: { code, status, message } } }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

async function mint(request: WikiFixtureRequest, deps: WikiFixtureDeps): Promise<WikiFixtureReply> {
  const parsed = MintRequest.safeParse(parseJson(await request.readBody()))
  if (!parsed.success) {
    return refusal(
      400,
      "validation_failed",
      `The body must be {"role": "community" | "enterprise", "worker"?: 0 to ${MAX_WORKER}, "withAiAdministrator"?: boolean}`,
    )
  }
  return { status: 201, body: { data: MintedSession.parse(await deps.mint(parsed.data)) } }
}

export async function answerWikiFixture(
  request: WikiFixtureRequest,
  deps: WikiFixtureDeps,
): Promise<WikiFixtureReply | null> {
  if (request.path !== WIKI_FIXTURE_PATH && request.path !== WIKI_FIXTURE_SESSIONS_PATH) return null
  if (!(await deps.enabled())) return refusal(404, "not_found", "Not found")
  if (request.path === WIKI_FIXTURE_PATH) {
    if (request.method !== "GET") return refusal(405, "method_not_allowed", "Method not allowed")
    return { status: 200, body: { data: { enabled: true, roles: Role.options } } }
  }
  if (request.method !== "POST") return refusal(405, "method_not_allowed", "Method not allowed")
  return mint(request, deps)
}

export function wikiFixtureHarnessApplies(
  command: "serve" | "build",
  environment: Readonly<Record<string, string | undefined>>,
): boolean {
  return command === "serve" && environment[FIXTURE_FLAG] === "1"
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    size += buffer.length
    if (size > MAX_BODY_BYTES) return ""
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString("utf8")
}

async function fixtureExport(server: ViteDevServer, name: string): Promise<Function> {
  const loaded: Record<string, unknown> = await server.ssrLoadModule(FIXTURE_MODULE)
  const value = loaded[name]
  if (typeof value !== "function") throw new Error(`${FIXTURE_MODULE} does not export ${name}`)
  return value
}

function devServerDeps(server: ViteDevServer): WikiFixtureDeps {
  const enabled = async () => (await fixtureExport(server, "isE2eWikiFixtureEnabled"))() === true
  return {
    enabled,
    mint: async (request) => {
      if (!(await enabled())) throw new Error("The wiki fixture is not enabled")
      return MintedSession.parse(await (await fixtureExport(server, "mintE2eWikiFixtureSession"))(request))
    },
  }
}

export function e2eWikiFixturePlugin(): Plugin {
  return {
    name: "admin-console-e2e-wiki-fixture",
    apply: (_config, env) => wikiFixtureHarnessApplies(env.command, process.env),
    configureServer(server) {
      const deps = devServerDeps(server)
      server.middlewares.use((req, res, next) => {
        const path = new URL(req.url ?? "/", "http://harness.invalid").pathname
        answerWikiFixture({ method: (req.method ?? "GET").toUpperCase(), path, readBody: () => readBody(req) }, deps)
          .then((reply) => {
            if (!reply) return next()
            res.statusCode = reply.status
            res.setHeader("content-type", "application/json")
            res.setHeader("cache-control", "no-store")
            res.end(JSON.stringify(reply.body))
          })
          .catch(next)
      })
    },
  }
}
