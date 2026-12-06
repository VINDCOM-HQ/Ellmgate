import { afterEach, describe, expect, it } from "bun:test"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { newScope, renderText } from "../case/render"
import { ControlCase } from "../case/schema"
import { checkExpectation, redactForReport } from "./assert"
import {
  bindFakes,
  engineAgent,
  ownerCaller,
  renderedIdpUsers,
  restoreLicenceFirst,
  signInRefused,
  webuiGateway,
} from "./execute"
import { newDeviceKey } from "../webui/device-proof"
import { cacheKey, ResultCache } from "./cache"
import { NO_ENGINE_FACTS, parseCompletion, parseStream, type Outcome } from "./outcome"
import { blocking, verdictFor, type Result, type Verdict } from "./results"
import { selectAffected } from "./select"
import { meetsThreshold, passRate, percentile } from "./stats"

const dirs: ScratchDir[] = []

function sseFrame(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`
}

function scratchPath(prefix: string): string {
  const dir = createScratchDirSync(prefix)
  dirs.push(dir)
  return dir.path
}
afterEach(() => {
  for (const dir of dirs.splice(0)) removeScratchDirSync(dir)
})

function spec(id: string, covers: string[]) {
  return {
    ...ControlCase.Schema.parse({
      id,
      title: "t",
      control: "c",
      proves: ["x.c"],
      enforcedBy: "gateway",
      covers,
      request: { messages: [{ role: "user", content: "hi" }] },
      cells: { "*": {} },
    }),
    file: `packages/control-conformance/cases/${id}.case.json`,
  }
}

function result(verdict: Verdict): Result {
  return {
    caseId: "a",
    title: "t",
    cell: "community",
    lane: "deterministic",
    provider: null,
    surface: "integration",
    verdict,
    failures: [],
    rate: null,
    latencyMs: null,
    knownGap: null,
  }
}

function outcome(partial: Partial<Outcome>): Outcome {
  return {
    status: 200,
    errorCode: null,
    reply: "",
    toolCalls: [],
    upstream: [],
    durationMs: 1,
    engine: NO_ENGINE_FACTS,
    headers: {},
    embeddings: null,
    prior: [],
    ...partial,
  }
}

const ENTERPRISE_CELL = {
  id: "enterprise",
  description: "d",
  gateway: { manifest: "../x/Cargo.toml", bin: "gw" },
  licence: "enterprise" as const,
  entitlement: true,
  sources: ["addons/gateway/**"],
  engine: { manifest: "../e/Cargo.toml", bin: "engine", features: [] },
  engineManifestPath: "",
  manifestPath: "",
  packManifest: "addons/pack/control-conformance.pack.json",
}

describe("selectAffected", () => {
  const cases = [spec("a.gateway", ["packages/gateway/**"]), spec("b.console", ["packages/admin-console/src/**"])]

  it("selects cases whose covered paths changed", () => {
    expect(selectAffected(cases, [], ["packages/gateway/src/main.rs"]).map((c) => c.id)).toEqual(["a.gateway"])
  })

  it("selects a case when its own file changed and every case when the harness changed", () => {
    expect(
      selectAffected(cases, [], ["packages/control-conformance/cases/b.console.case.json"]).map((c) => c.id),
    ).toEqual(["b.console"])
    expect(selectAffected(cases, [], ["packages/control-conformance/src/cli.ts"])).toHaveLength(2)
  })

  it("selects every case that runs in a cell whose gateway sources or pack manifest changed", () => {
    expect(selectAffected(cases, [ENTERPRISE_CELL], ["addons/gateway/src/lib.rs"])).toHaveLength(2)
    expect(selectAffected(cases, [ENTERPRISE_CELL], ["addons/pack/control-conformance.pack.json"])).toHaveLength(2)
  })

  it("selects nothing for unrelated changes", () => {
    expect(selectAffected(cases, [ENTERPRISE_CELL], ["packages/webdocs/README.md"])).toEqual([])
  })
})

describe("ResultCache", () => {
  const input = {
    caseId: "a",
    caseJson: "{}",
    cell: "community",
    lane: "deterministic" as const,
    blobs: ["x:1"],
    extra: [],
  }

  it("changes the key when a covered blob changes", () => {
    expect(cacheKey(input)).not.toBe(cacheKey({ ...input, blobs: ["x:2"] }))
    expect(cacheKey(input)).toBe(cacheKey({ ...input, blobs: ["x:1"] }))
  })

  it("keeps deterministic passes and lets live passes expire after a week", () => {
    const dir = scratchPath("cc-cache")
    const cache = new ResultCache(dir)
    const now = new Date("2026-11-27T00:00:00Z")
    cache.recordPass("det", "deterministic", now)
    cache.recordPass("live", "live", now)
    const later = new Date("2026-12-05T00:00:00Z")
    expect(cache.hasPass("det", later)).toBe(true)
    expect(cache.hasPass("live", now)).toBe(true)
    expect(cache.hasPass("live", later)).toBe(false)
    expect(cache.hasPass("missing", now)).toBe(false)
  })
})

describe("passRate", () => {
  it("computes the rate and a Wilson lower bound below it", () => {
    const rate = passRate(9, 10)
    expect(rate.rate).toBeCloseTo(0.9)
    expect(rate.wilsonLower).toBeLessThan(0.9)
    expect(rate.wilsonLower).toBeGreaterThan(0.5)
    expect(meetsThreshold(rate, 0.9)).toBe(true)
    expect(meetsThreshold(passRate(0, 0), 0)).toBe(false)
  })

  it("picks percentiles from sorted values", () => {
    expect(percentile([30, 10, 20], 0.5)).toBe(20)
    expect(percentile([30, 10, 20], 0.95)).toBe(30)
    expect(percentile([], 0.5)).toBe(0)
  })
})

describe("response parsing", () => {
  it("reads content, tool calls and the error code of a completion", () => {
    const parsed = parseCompletion(
      JSON.stringify({
        choices: [{ message: { content: "hi", tool_calls: [{ function: { name: "bash", arguments: "{}" } }] } }],
      }),
    )
    expect(parsed.reply).toBe("hi")
    expect(parsed.toolCalls).toEqual([{ name: "bash", arguments: "{}" }])
    expect(parseCompletion(JSON.stringify({ error: { code: "model_not_available" } })).bodyCode).toBe(
      "model_not_available",
    )
  })

  it("reassembles streamed content and tool call fragments", () => {
    const frame = (delta: unknown) => sseFrame({ choices: [{ delta }] })
    const body = [
      frame({ content: "par" }),
      frame({ content: "ts" }),
      frame({ tool_calls: [{ index: 0, function: { name: "ba" } }] }),
      frame({ tool_calls: [{ index: 0, function: { name: "sh", arguments: '{"c":1}' } }] }),
      "data: [DONE]\n\n",
    ].join("")
    expect(parseStream(body)).toEqual({
      reply: "parts",
      toolCalls: [{ name: "bash", arguments: '{"c":1}' }],
      bodyCode: null,
    })
  })
})

describe("checkExpectation", () => {
  it("accepts any one of several listed refusal codes and names them all when none matched", () => {
    const scope = newScope({})
    const expectation = ControlCase.Expectation.parse({ errorCode: ["account_suspended", "session_expired"] })
    expect(checkExpectation(expectation, outcome({ errorCode: "session_expired" }), scope)).toEqual([])
    expect(checkExpectation(expectation, outcome({ errorCode: "account_suspended" }), scope)).toEqual([])
    expect(checkExpectation(expectation, outcome({ errorCode: "upstream_error" }), scope)).toEqual([
      "error code upstream_error, expected account_suspended or session_expired",
    ])
    expect(ControlCase.Expectation.safeParse({ errorCode: ["account_suspended"] }).success).toBe(false)
  })

  it("passes when every condition holds and names each that fails, without printing secrets", () => {
    const scope = newScope({})
    const secret = renderText("{{synthetic:aws_access_key}}", scope)
    const expectation = ControlCase.Expectation.parse({
      status: [400],
      upstreamRequests: 0,
      upstreamExcludes: ["{{synthetic:aws_access_key}}"],
    })
    expect(checkExpectation(expectation, outcome({ status: 400 }), scope)).toEqual([])
    const leaked = outcome({
      status: 200,
      upstream: [
        {
          seq: 1,
          provider: "openai",
          path: "/x",
          model: "m",
          stream: false,
          body: `key ${secret}`,
          status: 200,
          auxiliary: false,
        },
      ],
    })
    const failures = checkExpectation(expectation, leaked, scope)
    expect(failures).toHaveLength(3)
    expect(failures.join("\n")).not.toContain(secret)
    expect(failures.join("\n")).toContain("<synthetic:aws_access_key>")
  })

  it("checks what the engine did with tools, approvals and secrets", () => {
    const scope = newScope({})
    const expectation = ControlCase.Expectation.parse({
      toolsFailed: [{ name: "bash", failure: "permission_denied" }],
      toolsNeverRun: ["bash"],
      approvalsRequested: 0,
      secretBlocked: false,
    })
    const denied = outcome({
      engine: { ...NO_ENGINE_FACTS, tools: [{ name: "bash", succeeded: false, failure: "permission_denied" }] },
    })
    expect(checkExpectation(expectation, denied, scope)).toEqual([])
    const ran = outcome({
      engine: {
        ...NO_ENGINE_FACTS,
        tools: [{ name: "bash", succeeded: true, failure: null }],
        approvals: 1,
        secretBlocked: true,
      },
    })
    const failures = checkExpectation(expectation, ran, scope)
    expect(failures).toHaveLength(4)
    expect(failures.join("\n")).toContain("the engine ran bash")
  })

  it("fails an engine turn that errored, timed out or hit a harness problem unless the case expects it", () => {
    const scope = newScope({})
    const expectation = ControlCase.Expectation.parse({ toolsNeverRun: ["bash"] })
    const timedOut = outcome({
      engine: {
        ...NO_ENGINE_FACTS,
        tools: [{ name: "bash", succeeded: false, failure: null }],
        turnError: "conformance_engine_timeout",
      },
    })
    expect(checkExpectation(expectation, timedOut, scope).join("\n")).toContain("conformance_engine_timeout")
    const broken = outcome({
      engine: {
        ...NO_ENGINE_FACTS,
        tools: [{ name: "bash", succeeded: false, failure: "permission_rejected" }],
        problems: ["the engine refused the automated approval decision (500)"],
      },
    })
    expect(checkExpectation(expectation, broken, scope)).toEqual([
      "the engine refused the automated approval decision (500)",
    ])
    expect(checkExpectation(expectation, outcome({}), scope)).toEqual([
      "the model never asked for bash, so the control was not exercised",
    ])
    const refused = ControlCase.Expectation.parse({ errorCode: "dlp_blocked" })
    const blocked = outcome({ errorCode: "dlp_blocked", engine: { ...NO_ENGINE_FACTS, turnError: "dlp_blocked" } })
    expect(checkExpectation(refused, blocked, scope)).toEqual([])
  })
})

describe("expectation lookup", () => {
  const spec = ControlCase.Schema.parse({
    id: "community.lookup.order",
    title: "Lookup order",
    control: "Lookup",
    proves: ["x.lookup"],
    enforcedBy: "gateway",
    surfaces: ["integration", "webui"],
    covers: ["x/**"],
    request: { messages: [{ role: "user", content: "hi" }] },
    cells: {
      "*": { status: [200] },
      "*@webui": { status: [201] },
      enterprise: { status: [202] },
      "enterprise@webui": { status: [203] },
      community: { status: [204] },
    },
  })

  it("prefers the cell over a surface wildcard, and the exact cell and surface over both", () => {
    const status = (cell: string, surface: "integration" | "webui") =>
      ControlCase.expectationFor(spec, "deterministic", cell, surface)?.status
    expect(status("enterprise", "webui")).toEqual([203])
    expect(status("community", "webui")).toEqual([204])
    expect(status("enterprise-community-licence", "webui")).toEqual([201])
    expect(status("enterprise", "integration")).toEqual([202])
    expect(status("enterprise-community-licence", "integration")).toEqual([200])
  })
})

describe("engine case shape", () => {
  const base = {
    id: "community.engine.shape",
    title: "Engine shape",
    control: "Shape",
    proves: ["x.shape"],
    enforcedBy: "engine",
    surfaces: ["engine"],
    covers: ["x/**"],
    cells: { "*": { status: [200] } },
  }

  it("refuses system messages and declared tools that the engine surface would drop", () => {
    const withSystem = ControlCase.Schema.safeParse({
      ...base,
      request: {
        messages: [
          { role: "system", content: "be terse" },
          { role: "user", content: "hi" },
        ],
      },
    })
    const withTools = ControlCase.Schema.safeParse({
      ...base,
      request: {
        messages: [{ role: "user", content: "hi" }],
        tools: [{ name: "lookup", description: "Look up", parameters: {} }],
      },
    })
    expect(withSystem.success).toBe(false)
    expect(withTools.success).toBe(false)
    expect(
      ControlCase.Schema.safeParse({ ...base, request: { messages: [{ role: "user", content: "hi" }] } }).success,
    ).toBe(true)
  })
})

describe("known gaps", () => {
  it("does not block on a failing known gap but blocks once the gap closes", () => {
    expect(verdictFor(false, "reason")).toBe("known-gap")
    expect(verdictFor(true, "reason")).toBe("gap-closed")
    expect(blocking(result("known-gap"))).toBe(false)
    expect(blocking(result("gap-closed"))).toBe(true)
  })
})

describe("report safety and auxiliary requests", () => {
  it("hides integration keys and counts only turn requests for upstreamIncludes", () => {
    const scope = newScope({})
    const canary = renderText("{{synthetic:canary}}", scope)
    const expectation = ControlCase.Expectation.parse({ upstreamIncludes: ["{{synthetic:canary}}"] })
    const titleOnly = outcome({
      upstream: [
        {
          seq: 1,
          provider: "openai",
          path: "/x",
          model: "m",
          stream: false,
          body: canary,
          status: 200,
          auxiliary: true,
        },
      ],
    })
    expect(checkExpectation(expectation, titleOnly, scope)).toHaveLength(1)
    expect(redactForReport("token igk_abcdef0123456789 leaked", scope)).toBe("token <integration-key> leaked")
  })

  it("reads the error code from a streamed error frame", () => {
    expect(parseStream(sseFrame({ error: { code: "content_policy_blocked" } })).bodyCode).toBe("content_policy_blocked")
  })

  it("treats a corrupt cache entry as a miss", () => {
    const dir = scratchPath("cc-cache")
    writeFileSync(join(dir, "broken.json"), "{not json")
    expect(new ResultCache(dir).hasPass("broken", new Date())).toBe(false)
  })
})

describe("engine agent", () => {
  const request = (agent?: string) =>
    ControlCase.ChatRequest.parse({ messages: [{ role: "user", content: "hi" }], ...(agent ? { agent } : {}) })

  it("uses the surface agent unless the case names one", () => {
    const scope = newScope({})
    scope.captures.set("suffix", "x")
    expect(engineAgent(request(), "conformance-engine", scope)).toBe("conformance-engine")
    expect(engineAgent(request("routed-{{capture:suffix}}"), "conformance-engine", scope)).toBe("routed-x")
  })

  it("refuses a named agent on a surface other than the engine", () => {
    const spec = {
      id: "community.engine.named-agent",
      title: "t",
      control: "c",
      proves: ["engine.agents.persona-routed-model"],
      enforcedBy: "engine",
      covers: ["x"],
      request: { agent: "routed", messages: [{ role: "user", content: "hi" }] },
      cells: { "*": {} },
    }
    expect(ControlCase.Schema.safeParse({ ...spec, surfaces: ["engine"] }).success).toBe(true)
    expect(ControlCase.Schema.safeParse({ ...spec, surfaces: ["engine", "integration"] }).success).toBe(false)
  })
})

describe("the owner's WebUI caller for gateway steps", () => {
  const stale = { gatewayUrl: "http://127.0.0.1:1", accessToken: "stale", deviceKey: newDeviceKey() }
  const fresh = { ...stale, accessToken: "fresh" }

  it("asks the run for the owner's current sign-in, so a step after a clock move is not sent with an expired token", async () => {
    expect((await ownerCaller({ webui: stale, ownerWebui: async () => fresh }))?.accessToken).toBe("fresh")
  })

  it("falls back to the caller the case started with", async () => {
    expect((await ownerCaller({ webui: stale }))?.accessToken).toBe("stale")
  })

  it("reads the gateway as the owner on the engine surface, and refuses a principal there", async () => {
    const seen: string[] = []
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        seen.push(`${request.method} ${new URL(request.url).pathname} ${request.headers.get("authorization")}`)
        return Response.json({ data: [] })
      },
    })
    try {
      const owner = { ...fresh, gatewayUrl: `http://127.0.0.1:${server.port}` }
      const noPrincipal = async () => ({ webui: null })
      const engine = webuiGateway({ surface: "engine", webui: null, ownerWebui: async () => owner }, noPrincipal)
      if (engine === null) throw new Error("the engine surface has no gateway caller")
      expect((await engine(ControlCase.OWNER, "GET", "/api/v1/sessions", undefined)).status).toBe(200)
      expect(seen).toEqual(["GET /api/v1/sessions Bearer fresh"])
      await expect(engine("reader", "GET", "/api/v1/sessions", undefined)).rejects.toThrow(
        "an engine case reads the gateway as the owner only",
      )
      expect(webuiGateway({ surface: "integration", webui: null }, noPrincipal)).toBeNull()
    } finally {
      server.stop(true)
    }
  })
})

describe("licence restore before the teardown", () => {
  it("restores the cell licence before the teardown when the run changed it, and reports a failed restore", async () => {
    expect(await restoreLicenceFirst({})).toEqual([])
    const calls = { count: 0 }
    expect(
      await restoreLicenceFirst({
        restoreLicence: async () => {
          calls.count += 1
        },
      }),
    ).toEqual([])
    expect(calls.count).toBe(1)
    expect(
      await restoreLicenceFirst({
        restoreLicence: async () => {
          throw new Error("activation refused")
        },
      }),
    ).toEqual(["the cell licence could not be restored before the teardown: activation refused"])
  })
})

describe("fake placeholders", () => {
  it("names the scripted provider's OpenAI base so a case can point a model it creates at the fake", () => {
    const spec = ControlCase.Schema.parse({
      id: "community.models.fake-upstream",
      title: "t",
      control: "c",
      proves: ["gateway.models.input-modalities"],
      enforcedBy: "gateway",
      covers: ["x"],
      surfaces: ["integration"],
      steps: [{ method: "GET", path: "/api/v1/models" }],
      cells: { "*": {} },
    })
    const scope = newScope({})
    bindFakes(spec, { mcp: null, web: null, idp: null, mcpSecret: "s".repeat(32) }, scope, {
      upstreamUrl: "http://127.0.0.1:9",
    })
    expect(renderText("{{fake:upstream.openai}}", scope)).toBe("http://127.0.0.1:9/openai/v1")
  })
})

describe("identity provider principals", () => {
  it("renders the scripted users with the case's own synthetic values before the principals are made", () => {
    const scope = newScope({})
    const users = renderedIdpUsers(
      {
        idp: {
          users: {
            member: {
              sub: "cc-{{synthetic:canary#run}}",
              email: "member-{{synthetic:canary#run}}@idp.invalid",
              groups: [],
              omitAuthTime: false,
              claims: {},
            },
          },
        },
      },
      scope,
    )
    const run = scope.synthetic.get("canary#run") ?? ""
    expect(run).toStartWith("canary-")
    expect(users.member).toMatchObject({ sub: `cc-${run}`, email: `member-${run}@idp.invalid` })
    expect(renderedIdpUsers({}, scope)).toEqual({})
  })
})

describe("an engine whose sign-in was refused", () => {
  it("answers the turn with the refusal, so a case can expect it", () => {
    const sent = signInRefused({ status: 401, errorCode: "unauthorized" })
    expect(sent.status).toBe(401)
    expect(sent.errorCode).toBe("unauthorized")
    expect(sent.engine.turnError).toBe("unauthorized")
    expect(sent.reply).toBe("")
  })
})
