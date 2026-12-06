import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { HOME_TENANT_ID } from "#lib/server/route-access.test-fixture.ts"
import {
  PRINCIPALS,
  createSessionAccess,
  isCsrfGuarded,
  sessionEvent,
} from "#lib/server/session-route-access.test-fixture.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualLicenseFeatures from "#lib/server/license-features.ts"

type RouteHandler = (event: never) => Response | Promise<Response>

export type DiscordUserHandler =
  | "discordStatus"
  | "discordDisconnect"
  | "discordConnect"
  | "discordAuthorization"
  | "discordCallback"

export interface BotHostAccountRouteCase {
  readonly method: "GET" | "POST" | "DELETE"
  readonly handler: DiscordUserHandler
}

export interface BotHostAccountRouteSpec {
  readonly route: Readonly<Record<string, unknown>>
  readonly path: string
  readonly params?: Readonly<Record<string, string>>
  readonly cases: readonly BotHostAccountRouteCase[]
}

const access = createSessionAccess()
const delegated: Array<{ handler: DiscordUserHandler; request: Request; flowId: string | undefined }> = []
const licenceChecks: Array<{ tenantId: string; feature: string }> = []
const state: { unlicensed: boolean; handlerFailure: ApiError | null } = { unlicensed: false, handlerFailure: null }

function recordingHandler(handler: DiscordUserHandler) {
  return async (request: Request, flowId?: string): Promise<Response> => {
    delegated.push({ handler, request, flowId })
    if (state.handlerFailure) throw state.handlerFailure
    return Response.json({ data: { handler } })
  }
}

export function installBotHostAccountRouteMocks(): void {
  mock.module("#lib/server/auth.ts", () => ({
    ...actualAuth,
    requireAuth: access.requireAuth,
    requireRole: access.requireRole,
  }))
  mock.module("#lib/server/license-features.ts", () => ({
    ...actualLicenseFeatures,
    requireEnterpriseFeature: async (tenantId: string, feature: string) => {
      licenceChecks.push({ tenantId, feature })
      if (state.unlicensed) throw new ApiError(403, "Enterprise licence required", "license_required")
      return {}
    },
  }))
  mock.module("@vindcom/bot-console", () => ({
    createBotConsole: () => ({
      user: {
        discordStatus: recordingHandler("discordStatus"),
        discordDisconnect: recordingHandler("discordDisconnect"),
        discordConnect: recordingHandler("discordConnect"),
        discordAuthorization: recordingHandler("discordAuthorization"),
        discordCallback: recordingHandler("discordCallback"),
      },
    }),
  }))
}

function handlerOf(route: Readonly<Record<string, unknown>>, method: string): RouteHandler {
  const candidate = route[method]
  if (typeof candidate !== "function") throw new Error(`The route does not export ${method}`)
  return candidate as RouteHandler
}

function invoke(spec: BotHostAccountRouteSpec, gate: BotHostAccountRouteCase): Promise<Response> {
  const body = gate.method === "POST" ? { code: "oauth-code", iss: null, error: null } : undefined
  return Promise.resolve(
    handlerOf(
      spec.route,
      gate.method,
    )(sessionEvent(`http://localhost${spec.path}`, { method: gate.method, body }, { ...spec.params })),
  )
}

export function describeBotHostAccountRoute(spec: BotHostAccountRouteSpec): void {
  for (const gate of spec.cases) {
    describe(`${gate.method} ${spec.path}`, () => {
      beforeEach(() => {
        delegated.length = 0
        licenceChecks.length = 0
        state.unlicensed = false
        state.handlerFailure = null
        access.signIn(PRINCIPALS.member)
      })

      it("answers 401 without a session before the Enterprise module is reached", async () => {
        access.signOut()
        expect((await invoke(spec, gate)).status).toBe(401)
        expect(delegated).toEqual([])
        expect(licenceChecks).toEqual([])
      })

      it("answers 403 license_required when the tenant has no bot host licence", async () => {
        state.unlicensed = true
        const response = await invoke(spec, gate)
        expect(response.status).toBe(403)
        const body = (await response.json()) as { error?: { code?: string } }
        expect(body.error?.code).toBe("license_required")
        expect(delegated).toEqual([])
      })

      if (gate.method !== "GET") {
        it("is guarded by the CSRF check for the unsafe method", () => {
          expect(isCsrfGuarded(spec.path, gate.method)).toBe(true)
        })
      }

      it("checks the licence for the caller's own tenant and hands the untouched request to the handler", async () => {
        const response = await invoke(spec, gate)
        expect(response.status).toBe(200)
        expect(licenceChecks).toEqual([{ tenantId: HOME_TENANT_ID, feature: "botHosts" }])
        expect(delegated.map((entry) => entry.handler)).toEqual([gate.handler])
        expect(new URL(delegated[0]?.request.url ?? "").pathname).toBe(spec.path)
        expect(delegated[0]?.flowId).toBe(spec.params?.flowId)
      })

      it("surfaces the handler's 403 and 400 refusals unchanged", async () => {
        state.handlerFailure = new ApiError(403, "This Discord link belongs to another user")
        expect((await invoke(spec, gate)).status).toBe(403)
        state.handlerFailure = new ApiError(400, "Invalid request")
        expect((await invoke(spec, gate)).status).toBe(400)
      })
    })
  }
}
