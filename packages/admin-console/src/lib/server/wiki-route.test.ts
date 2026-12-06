import { beforeEach, describe, expect, it, mock } from "bun:test"
import { isActionFailure, isHttpError, isRedirect } from "@sveltejs/kit"
import { featureAccessMessage } from "@vindcom/platform-core/schemas/license-access"
import { enterpriseErrorView } from "#lib/enterprise-ui/error-view.ts"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

const TENANT = "11110000-0000-4000-8000-000000000001"

const state = { authenticated: true, editionInstalled: true, licensed: true, loaderCalls: 0, serverFault: false }

const WIKI_ACTION_ROUTES = [
  "graph/+page.server.ts",
  "operations/lab/+page.server.ts",
  "operations/librarian/+page.server.ts",
  "operations/retrieval/+page.server.ts",
  "operations/runtime/+page.server.ts",
  "policy/+page.server.ts",
  "review/+page.server.ts",
  "source-compiler/intake/+page.server.ts",
  "source-compiler/[candidateId]/+page.server.ts",
] as const

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => {
    if (!state.authenticated) throw new ApiError(401, "Authentication required")
    return { tenantId: TENANT, userId: "user-1", email: "user@example.test", roles: [], session: null }
  },
}))

mock.module("#lib/server/license-features.ts", () => ({
  requireLicenseFeature: async () => {
    if (!state.licensed) throw new ApiError(403, featureAccessMessage("needs_enterprise") ?? "", "license_required")
    return { features: {} }
  },
}))

mock.module("#lib/server/enterprise-loader.ts", () => ({
  LICENSE_REQUIRED_CODE: "license_required",
  isEnterpriseEditionRequired: (error: unknown) => error instanceof EnterpriseEditionRequired,
  loadHiveMindConsole: async () => {
    state.loaderCalls += 1
    if (!state.editionInstalled) throw new EnterpriseEditionRequired()
    if (state.serverFault) throw new ApiError(503, "HiveMind is not ready", "hivemind_unavailable")
    return { courier: { isConfigured: () => true } }
  },
}))

const wikiRoute = await import("./wiki-route")

async function caught(run: () => Promise<unknown>): Promise<unknown> {
  return run().then(
    () => null,
    (error: unknown) => error,
  )
}

const actionEvent = () => ({
  request: new Request("http://localhost/wiki/policy?/provisionSubject", { method: "POST" }),
  url: new URL("http://localhost/wiki/policy?/provisionSubject"),
  params: { candidateId: "66660000-0000-4000-8000-000000000006" },
})

beforeEach(() => {
  state.authenticated = true
  state.editionInstalled = true
  state.licensed = true
  state.loaderCalls = 0
  state.serverFault = false
})

function cardOf(refused: unknown) {
  return isHttpError(refused, 403) ? enterpriseErrorView(403, refused.body) : null
}

describe("requireWikiAction", () => {
  it("returns the HiveMind console module when the edition and licence are present", async () => {
    const hiveMind = await wikiRoute.requireWikiAction(actionEvent())
    expect(hiveMind.courier.isConfigured()).toBe(true)
  })

  it("answers 403 license_required without the Enterprise package", async () => {
    state.editionInstalled = false
    const error = await caught(() => wikiRoute.requireWikiAction(actionEvent()))
    expect(isHttpError(error, 403)).toBe(true)
    if (!isHttpError(error)) return
    expect(error.body.code).toBe("license_required")
    expect(error.body.message).not.toMatch(/node_modules|[\\/]src[\\/]|ee[\\/]/)
  })

  it("answers 403 without the HiveMind licence", async () => {
    state.licensed = false
    const error = await caught(() => wikiRoute.requireWikiAction(actionEvent()))
    expect(isHttpError(error, 403)).toBe(true)
  })

  it("labels the edition card HiveMind when the Enterprise package is absent", async () => {
    state.editionInstalled = false
    const card = cardOf(await caught(() => wikiRoute.requireWikiAction(actionEvent())))
    expect(card).toEqual({ kind: "edition", featureLabel: "HiveMind Wiki" })
  })

  it("labels the licence card HiveMind when the HiveMind licence is missing", async () => {
    state.licensed = false
    const card = cardOf(await caught(() => wikiRoute.requireWikiAction(actionEvent())))
    expect(card).toEqual({ kind: "licence", access: "needs_enterprise", featureLabel: "HiveMind Wiki" })
  })

  it("keeps a server failure as its own status, not a licence card", async () => {
    state.serverFault = true
    const refused = await caught(() => wikiRoute.requireWikiAction(actionEvent()))
    expect(isHttpError(refused, 503)).toBe(true)
    if (isHttpError(refused)) expect(refused.body.code).toBe("hivemind_unavailable")
  })

  it("answers 401 before checking the edition for an unauthenticated caller", async () => {
    state.authenticated = false
    state.editionInstalled = false
    const error = await caught(() => wikiRoute.requireWikiAction(actionEvent()))
    expect(isHttpError(error, 401)).toBe(true)
    expect(state.loaderCalls).toBe(0)
  })
})

describe("settleWikiAction", () => {
  it("returns success data unchanged", () => {
    expect(wikiRoute.settleWikiAction({ kind: "success", data: { ok: true } })).toEqual({ ok: true })
  })

  it("turns a failure into a SvelteKit action failure with its status", () => {
    const settled = wikiRoute.settleWikiAction({ kind: "failure", status: 409, data: { error: "conflict" } })
    expect(isActionFailure(settled)).toBe(true)
    if (!isActionFailure(settled)) return
    expect(settled.status).toBe(409)
    expect(settled.data).toEqual({ error: "conflict" })
  })

  it("throws a SvelteKit redirect for a redirect result", () => {
    let thrown: unknown = null
    try {
      wikiRoute.settleWikiAction({ kind: "redirect", status: 303, location: "/wiki/source-compiler/abc" })
    } catch (error) {
      thrown = error
    }
    expect(isRedirect(thrown)).toBe(true)
  })
})

describe("loadWikiPage", () => {
  it("answers 403 license_required without the Enterprise package", async () => {
    state.editionInstalled = false
    const error = await caught(() =>
      wikiRoute.loadWikiPage(
        {
          ...actionEvent(),
          parent: async () => ({ tenantId: TENANT, isAdmin: true, hiveMindEntitled: true, courierConfigured: true }),
        },
        async () => ({}),
      ),
    )
    expect(isHttpError(error, 403)).toBe(true)
    if (!isHttpError(error)) return
    expect(error.body.code).toBe("license_required")
  })

  const pageEvent = () => ({
    ...actionEvent(),
    parent: async () => ({ tenantId: TENANT, isAdmin: true, hiveMindEntitled: true, courierConfigured: true }),
  })

  it("answers 401 for an unauthenticated caller before loading the Enterprise module or running the loader", async () => {
    state.authenticated = false
    let ran = false
    const error = await caught(() =>
      wikiRoute.loadWikiPage(pageEvent(), async () => {
        ran = true
        return {}
      }),
    )
    expect(isHttpError(error, 401)).toBe(true)
    expect(state.loaderCalls).toBe(0)
    expect(ran).toBe(false)
  })

  it("answers 403 without the HiveMind licence and never runs the Enterprise loader", async () => {
    state.licensed = false
    let ran = false
    const error = await caught(() =>
      wikiRoute.loadWikiPage(pageEvent(), async () => {
        ran = true
        return {}
      }),
    )
    expect(isHttpError(error, 403)).toBe(true)
    expect(ran).toBe(false)
  })

  it("runs the Enterprise loader for a signed-in, licensed caller", async () => {
    expect(await wikiRoute.loadWikiPage(pageEvent(), async () => ({ ok: true }))).toEqual({ ok: true })
  })
})

describe("every wiki form action", () => {
  for (const route of WIKI_ACTION_ROUTES) {
    it(`${route} answers 403 for each action without the Enterprise package`, async () => {
      state.editionInstalled = false
      const mod: { actions: Record<string, (event: ReturnType<typeof actionEvent>) => Promise<unknown>> } =
        await import(`../../routes/wiki/${route}`)
      const names = Object.keys(mod.actions)
      expect(names.length).toBeGreaterThan(0)
      for (const name of names) {
        const action = mod.actions[name]
        if (!action) continue
        const error = await caught(() => action(actionEvent()))
        expect(`${route}?/${name}:${isHttpError(error, 403)}`).toBe(`${route}?/${name}:true`)
      }
    })

    it(`${route} answers 403 for each action without the HiveMind licence`, async () => {
      state.licensed = false
      const mod: { actions: Record<string, (event: ReturnType<typeof actionEvent>) => Promise<unknown>> } =
        await import(`../../routes/wiki/${route}`)
      for (const [name, action] of Object.entries(mod.actions)) {
        const error = await caught(() => action(actionEvent()))
        expect(`${route}?/${name}:${isHttpError(error, 403)}`).toBe(`${route}?/${name}:true`)
      }
    })
  }
})

describe("loadWikiHiveMind", () => {
  it("labels the edition card HiveMind in a Community build without the Enterprise package", async () => {
    state.editionInstalled = false
    expect(cardOf(await caught(() => wikiRoute.loadWikiHiveMind()))).toEqual({
      kind: "edition",
      featureLabel: "HiveMind Wiki",
    })
  })

  it("returns the HiveMind console module when the Enterprise package is present", async () => {
    const hiveMind = await wikiRoute.loadWikiHiveMind()
    expect(hiveMind.courier.isConfigured()).toBe(true)
  })
})
