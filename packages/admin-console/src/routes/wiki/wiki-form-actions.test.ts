import { beforeEach, describe, expect, it, mock } from "bun:test"
import { isHttpError } from "@sveltejs/kit"
import { featureAccessMessage } from "@vindcom/platform-core/schemas/license-access"
import type { HiveMindActionEvent } from "@vindcom/platform-core/enterprise-contracts/hivemind-console"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"
import { PermissionGate } from "#lib/server/permission-gate.ts"

const TENANT = "11110000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "f0000000-0000-4000-8000-00000000000f"
const CANDIDATE_ID = "66660000-0000-4000-8000-000000000006"

type ModuleCall = { readonly name: string; readonly fields: Record<string, string> }

const state: {
  editionInstalled: boolean
  licensed: boolean
  operatorRefused: boolean
  calls: ModuleCall[]
} = { editionInstalled: true, licensed: true, operatorRefused: false, calls: [] }

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => ({
    tenantId: TENANT,
    userId: "user-1",
    email: "user@example.test",
    roles: [],
    session: null,
  }),
}))

mock.module("#lib/server/license-features.ts", () => ({
  requireLicenseFeature: async () => {
    if (!state.licensed) throw new ApiError(403, featureAccessMessage("needs_enterprise") ?? "", "license_required")
    return { features: {} }
  },
}))

async function formFields(event: HiveMindActionEvent): Promise<Record<string, string>> {
  return Object.fromEntries([...(await event.request.formData()).entries()].map(([key, value]) => [key, String(value)]))
}

function action(name: string) {
  return async (event: HiveMindActionEvent) => {
    state.calls.push({ name, fields: await formFields(event) })
    if (state.operatorRefused) throw PermissionGate.refusal("missing_permission", ["manage_knowledge"])
    return { kind: "success" as const, data: { ran: name } }
  }
}

function load(name: string) {
  return async () => {
    state.calls.push({ name, fields: {} })
    return { loaded: name, isDevelopment: true }
  }
}

const hiveMindModule = {
  wiki: {
    sections: { load: load("sections.load") },
    activity: { load: load("activity.load") },
    audit: { load: load("audit.load") },
    graph: { load: load("graph.load"), rebuild: action("graph.rebuild") },
    overview: { load: load("overview.load") },
    pageDetail: { load: load("pageDetail.load") },
    sessions: { loadRollup: load("sessions.loadRollup") },
    operations: {
      load: load("operations.load"),
      actions: {
        setMode: action("operations.setMode"),
        setParticipation: action("operations.setParticipation"),
        setGraph: action("operations.setGraph"),
        setSemanticRetrieval: action("operations.setSemanticRetrieval"),
        setLibrarian: action("operations.setLibrarian"),
        testLibrarianPrompt: action("operations.testLibrarianPrompt"),
        runEmbeddingsBackfill: action("operations.runEmbeddingsBackfill"),
        runPilotSim: action("operations.runPilotSim"),
        resetPilotSim: action("operations.resetPilotSim"),
      },
    },
    policy: {
      load: load("policy.load"),
      actions: {
        provisionSubject: action("policy.provisionSubject"),
        departmentMembership: action("policy.departmentMembership"),
        departmentContribution: action("policy.departmentContribution"),
        crossDepartmentRead: action("policy.crossDepartmentRead"),
        createDepartment: action("policy.createDepartment"),
        createScope: action("policy.createScope"),
        scopeMembership: action("policy.scopeMembership"),
        scopeContribution: action("policy.scopeContribution"),
        governanceCapability: action("policy.governanceCapability"),
      },
    },
    review: {
      load: load("review.load"),
      decide: action("review.decide"),
      resolveDispute: action("review.resolveDispute"),
    },
    sourceCompiler: { load: load("sourceCompiler.load") },
    sourceCandidate: {
      load: load("sourceCandidate.load"),
      trust: action("sourceCandidate.trust"),
      propose: action("sourceCandidate.propose"),
      promote: action("sourceCandidate.promote"),
    },
    sourceIntake: { load: load("sourceIntake.load"), submit: action("sourceIntake.submit") },
  },
}

mock.module("#lib/server/enterprise-loader.ts", () => ({
  LICENSE_REQUIRED_CODE: "license_required",
  isEnterpriseEditionRequired: (error: unknown) => error instanceof EnterpriseEditionRequired,
  loadHiveMindConsole: async () => {
    if (!state.editionInstalled) throw new EnterpriseEditionRequired()
    return hiveMindModule
  },
}))

type RouteHandler = (event: never) => Promise<unknown>
type RouteModule = { readonly load?: RouteHandler; readonly actions?: Readonly<Record<string, RouteHandler>> }

const ROUTES: Readonly<Record<string, RouteModule>> = {
  "": await import("./+page.server.ts"),
  activity: await import("./activity/+page.server.ts"),
  audit: await import("./audit/+page.server.ts"),
  graph: await import("./graph/+page.server.ts"),
  "operations/lab": await import("./operations/lab/+page.server.ts"),
  "operations/librarian": await import("./operations/librarian/+page.server.ts"),
  "operations/retrieval": await import("./operations/retrieval/+page.server.ts"),
  "operations/runtime": await import("./operations/runtime/+page.server.ts"),
  "operations/sessions": await import("./operations/sessions/+page.server.ts"),
  overview: await import("./overview/+page.server.ts"),
  "page/[page]": await import("./page/[page]/+page.server.ts"),
  policy: await import("./policy/+page.server.ts"),
  review: await import("./review/+page.server.ts"),
  "source-compiler": await import("./source-compiler/+page.server.ts"),
  "source-compiler/[candidateId]": await import("./source-compiler/[candidateId]/+page.server.ts"),
  "source-compiler/intake": await import("./source-compiler/intake/+page.server.ts"),
}

function routeEvent(route: string, actionName: string | null, fields: Record<string, string>) {
  const path = `/wiki/${route.replace("[candidateId]", CANDIDATE_ID).replace("[page]", "sample")}`
  const url = new URL(`http://localhost${path}${actionName === null ? "" : `?/${actionName}`}`)
  return {
    url,
    params: { page: "sample", candidateId: CANDIDATE_ID },
    request: new Request(url, actionName === null ? {} : { method: "POST", body: new URLSearchParams(fields) }),
    parent: async () => ({ tenantId: TENANT, isAdmin: true, hiveMindEntitled: true, courierConfigured: true }),
  }
}

function routeAction(route: string, actionName: string): RouteHandler {
  const handler = ROUTES[route]?.actions?.[actionName]
  if (!handler) throw new Error(`No ${actionName} action on /wiki/${route}`)
  return handler
}

async function outcome(run: () => Promise<unknown>): Promise<unknown> {
  return run().then(
    (value) => value,
    (error: unknown) => error,
  )
}

function postAction(route: string, actionName: string, fields: Record<string, string>): Promise<unknown> {
  const handler = routeAction(route, actionName)
  return outcome(() => handler(routeEvent(route, actionName, fields) as never))
}

function refusalOf(value: unknown): { status: number; code: unknown } | null {
  return isHttpError(value) ? { status: value.status, code: value.body.code } : null
}

async function expectGatedAndForwarded(
  route: string,
  actionName: string,
  moduleAction: string,
  fields: Record<string, string>,
): Promise<void> {
  state.licensed = false
  expect(refusalOf(await postAction(route, actionName, fields))).toEqual({ status: 403, code: "license_required" })
  expect(state.calls).toEqual([])

  state.licensed = true
  expect(await postAction(route, actionName, fields)).toEqual({ ran: moduleAction })
  expect(state.calls).toEqual([{ name: moduleAction, fields }])
}

const EVERY_ACTION: readonly (readonly [string, string])[] = Object.entries(ROUTES).flatMap(([route, mod]) =>
  Object.keys(mod.actions ?? {}).map((actionName) => [route, actionName] as const),
)

const EVERY_LOAD: readonly string[] = Object.entries(ROUTES)
  .filter(([, mod]) => mod.load !== undefined)
  .map(([route]) => route)

beforeEach(() => {
  state.editionInstalled = true
  state.licensed = true
  state.operatorRefused = false
  state.calls = []
})

describe("every wiki page and form action", () => {
  it("lists every wiki form action the console serves", () => {
    expect(EVERY_ACTION.map(([route, name]) => `${route}?/${name}`).sort()).toEqual(
      [
        "graph?/rebuild",
        "operations/lab?/resetPilotSim",
        "operations/lab?/runPilotSim",
        "operations/librarian?/setLibrarian",
        "operations/librarian?/testLibrarianPrompt",
        "operations/retrieval?/runEmbeddingsBackfill",
        "operations/retrieval?/setSemanticRetrieval",
        "operations/runtime?/setGraph",
        "operations/runtime?/setMode",
        "operations/runtime?/setParticipation",
        "policy?/createDepartment",
        "policy?/createScope",
        "policy?/crossDepartmentRead",
        "policy?/departmentContribution",
        "policy?/departmentMembership",
        "policy?/governanceCapability",
        "policy?/provisionSubject",
        "policy?/scopeContribution",
        "policy?/scopeMembership",
        "review?/decide",
        "review?/resolveDispute",
        "source-compiler/[candidateId]?/promote",
        "source-compiler/[candidateId]?/propose",
        "source-compiler/[candidateId]?/trust",
        "source-compiler/intake?/default",
      ].sort(),
    )
  })

  it("refuses every wiki page load and form action without the hiveMind licence with 403 license_required before the HiveMind module runs", async () => {
    state.licensed = false
    for (const route of EVERY_LOAD) {
      const handler = ROUTES[route]?.load
      if (!handler) continue
      const refused = await outcome(() => handler(routeEvent(route, null, {}) as never))
      expect({ route, refusal: refusalOf(refused) }).toEqual({
        route,
        refusal: { status: 403, code: "license_required" },
      })
    }
    for (const [route, actionName] of EVERY_ACTION) {
      const refused = await postAction(route, actionName, { reason: "x" })
      expect({ route, actionName, refusal: refusalOf(refused) }).toEqual({
        route,
        actionName,
        refusal: { status: 403, code: "license_required" },
      })
    }
    expect(EVERY_LOAD.length).toBeGreaterThan(10)
    expect(state.calls).toEqual([])
  })

  it("refuses every wiki page load and form action in a Community build without the HiveMind package with 403 license_required", async () => {
    state.editionInstalled = false
    for (const route of EVERY_LOAD) {
      const handler = ROUTES[route]?.load
      if (!handler) continue
      const refused = await outcome(() => handler(routeEvent(route, null, {}) as never))
      expect({ route, refusal: refusalOf(refused) }).toEqual({
        route,
        refusal: { status: 403, code: "license_required" },
      })
    }
    for (const [route, actionName] of EVERY_ACTION) {
      const refused = await postAction(route, actionName, {})
      expect({ route, actionName, refusal: refusalOf(refused) }).toEqual({
        route,
        actionName,
        refusal: { status: 403, code: "license_required" },
      })
    }
    expect(state.calls).toEqual([])
  })

  it("answers 403 forbidden, not a licence refusal, when the HiveMind module refuses a caller without manage_knowledge on every wiki form action", async () => {
    state.operatorRefused = true
    for (const [route, actionName] of EVERY_ACTION) {
      const refused = await postAction(route, actionName, {})
      expect({ route, actionName, refusal: refusalOf(refused) }).toEqual({
        route,
        actionName,
        refusal: { status: 403, code: "forbidden" },
      })
    }
    expect(state.calls).toHaveLength(EVERY_ACTION.length)
  })

  it("passes a foreign-tenant negative control field to the HiveMind module untouched, which owns the refusal", async () => {
    expect(await postAction("policy", "createDepartment", { displayName: "Legal", tenantId: FOREIGN_TENANT })).toEqual({
      ran: "policy.createDepartment",
    })
    expect(state.calls).toEqual([
      { name: "policy.createDepartment", fields: { displayName: "Legal", tenantId: FOREIGN_TENANT } },
    ])
  })
})

describe("runtime operations actions", () => {
  it("runtime ?/setMode is licence gated and forwards the posted mode to the HiveMind setMode action", async () => {
    await expectGatedAndForwarded("operations/runtime", "setMode", "operations.setMode", { mode: "shadow" })
  })

  it("runtime ?/setGraph is licence gated and forwards the posted graph switch to the HiveMind setGraph action", async () => {
    await expectGatedAndForwarded("operations/runtime", "setGraph", "operations.setGraph", { graphEnabled: "true" })
  })
})

describe("retrieval operations actions", () => {
  it("retrieval ?/setSemanticRetrieval is licence gated and forwards the posted mode to the HiveMind setSemanticRetrieval action", async () => {
    await expectGatedAndForwarded("operations/retrieval", "setSemanticRetrieval", "operations.setSemanticRetrieval", {
      semanticRetrievalMode: "enabled",
    })
  })

  it("retrieval ?/runEmbeddingsBackfill is licence gated and forwards the backfill options to the HiveMind runEmbeddingsBackfill action", async () => {
    await expectGatedAndForwarded("operations/retrieval", "runEmbeddingsBackfill", "operations.runEmbeddingsBackfill", {
      limit: "100",
      dryRun: "true",
    })
  })
})

describe("librarian operations actions", () => {
  it("librarian ?/setLibrarian is licence gated and forwards the Librarian settings to the HiveMind setLibrarian action", async () => {
    await expectGatedAndForwarded("operations/librarian", "setLibrarian", "operations.setLibrarian", {
      librarianMode: "deterministic",
      nearbySectionLimit: "8",
    })
  })

  it("librarian ?/testLibrarianPrompt is licence gated and reaches the HiveMind testLibrarianPrompt action", async () => {
    await expectGatedAndForwarded("operations/librarian", "testLibrarianPrompt", "operations.testLibrarianPrompt", {})
  })
})

describe("lab operations actions", () => {
  it("lab ?/runPilotSim is licence gated and forwards the chosen program to the HiveMind runPilotSim action", async () => {
    await expectGatedAndForwarded("operations/lab", "runPilotSim", "operations.runPilotSim", { program: "vendor_risk" })
  })

  it("lab ?/resetPilotSim is licence gated and reaches the HiveMind resetPilotSim action", async () => {
    await expectGatedAndForwarded("operations/lab", "resetPilotSim", "operations.resetPilotSim", {})
  })
})

describe("policy actions", () => {
  it("policy ?/provisionSubject is licence gated and forwards the clearance change to the HiveMind provisionSubject action", async () => {
    await expectGatedAndForwarded("policy", "provisionSubject", "policy.provisionSubject", {
      userId: "u-1",
      clearance: "internal",
      reason: "review",
    })
  })

  it("policy ?/departmentMembership is licence gated and forwards the membership change to the HiveMind departmentMembership action", async () => {
    await expectGatedAndForwarded("policy", "departmentMembership", "policy.departmentMembership", {
      userId: "u-1",
      departmentKey: "finance",
      grant: "true",
      reason: "review",
    })
  })

  it("policy ?/departmentContribution is licence gated and forwards the contribution change to the HiveMind departmentContribution action", async () => {
    await expectGatedAndForwarded("policy", "departmentContribution", "policy.departmentContribution", {
      userId: "u-1",
      grant: "true",
      reason: "review",
    })
  })

  it("policy ?/crossDepartmentRead is licence gated and forwards the read grant to the HiveMind crossDepartmentRead action", async () => {
    await expectGatedAndForwarded("policy", "crossDepartmentRead", "policy.crossDepartmentRead", {
      userId: "u-1",
      departmentKey: "legal",
      grant: "true",
      reason: "review",
    })
  })

  it("policy ?/createDepartment is licence gated and forwards the new department to the HiveMind createDepartment action", async () => {
    await expectGatedAndForwarded("policy", "createDepartment", "policy.createDepartment", {
      displayName: "Legal",
      reason: "review",
    })
  })

  it("policy ?/createScope is licence gated and forwards the new scope to the HiveMind createScope action", async () => {
    await expectGatedAndForwarded("policy", "createScope", "policy.createScope", {
      scopeType: "team",
      displayName: "Platform",
      reason: "review",
    })
  })

  it("policy ?/scopeMembership is licence gated and forwards the scope membership change to the HiveMind scopeMembership action", async () => {
    await expectGatedAndForwarded("policy", "scopeMembership", "policy.scopeMembership", {
      userId: "u-1",
      scopeType: "team",
      scopeKey: "platform",
      grant: "true",
      reason: "review",
    })
  })

  it("policy ?/scopeContribution is licence gated and forwards the scope contribution change to the HiveMind scopeContribution action", async () => {
    await expectGatedAndForwarded("policy", "scopeContribution", "policy.scopeContribution", {
      userId: "u-1",
      scopeType: "project",
      grant: "false",
      reason: "review",
    })
  })

  it("policy ?/governanceCapability is licence gated and forwards the capability change to the HiveMind governanceCapability action", async () => {
    await expectGatedAndForwarded("policy", "governanceCapability", "policy.governanceCapability", {
      userId: "u-1",
      capabilityId: "memory_review",
      grant: "true",
      reason: "review",
    })
  })
})

describe("review and source actions", () => {
  it("review ?/decide is licence gated and forwards the decision to the HiveMind review decide action", async () => {
    await expectGatedAndForwarded("review", "decide", "review.decide", { reviewId: "r-1", decision: "approve" })
  })

  it("review ?/resolveDispute is licence gated and forwards the outcome to the HiveMind resolveDispute action", async () => {
    await expectGatedAndForwarded("review", "resolveDispute", "review.resolveDispute", {
      disputeId: "d-1",
      outcome: "resolved",
    })
  })

  it("source candidate ?/trust is licence gated and reaches the HiveMind source candidate trust action", async () => {
    await expectGatedAndForwarded("source-compiler/[candidateId]", "trust", "sourceCandidate.trust", {})
  })

  it("source candidate ?/propose is licence gated and reaches the HiveMind source candidate propose action", async () => {
    await expectGatedAndForwarded("source-compiler/[candidateId]", "propose", "sourceCandidate.propose", {})
  })

  it("source candidate ?/promote is licence gated and reaches the HiveMind source candidate promote action", async () => {
    await expectGatedAndForwarded("source-compiler/[candidateId]", "promote", "sourceCandidate.promote", {})
  })

  it("source intake default action is licence gated and forwards the new source to the HiveMind source intake submit action", async () => {
    await expectGatedAndForwarded("source-compiler/intake", "default", "sourceIntake.submit", {
      intakeKind: "paste",
      title: "Runbook",
    })
  })

  it("graph ?/rebuild is licence gated and reaches the HiveMind graph rebuild action", async () => {
    await expectGatedAndForwarded("graph", "rebuild", "graph.rebuild", {})
  })
})
