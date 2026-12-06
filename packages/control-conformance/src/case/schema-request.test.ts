import { describe, expect, it } from "bun:test"
import { ControlCase } from "./schema"

const BASE = {
  id: "scratch.gateway.case",
  title: "t",
  control: "c",
  proves: ["x.c"],
  enforcedBy: "gateway",
  covers: ["packages/gateway/**"],
  cells: { "*": {} },
}

const SAY = [{ role: "user", content: "hi" }]
const PNG = { fixture: { type: "png" } }
const REMOTE = { url: "http://images.fixture.invalid/cat.png" }

function issues(value: unknown): string[] {
  const parsed = ControlCase.Schema.safeParse(value)
  return parsed.success ? [] : parsed.error.issues.map((issue) => issue.message)
}

describe("request kinds", () => {
  it("defaults to a chat request and accepts embeddings and responses on the integration surface", () => {
    const chat = ControlCase.Schema.parse({ ...BASE, request: { messages: SAY } })
    expect(chat.request?.kind).toBe("chat")
    expect(chat.request?.repeat).toBe(1)
    expect(chat.request?.before).toEqual([])
    const embeddings = ControlCase.Schema.parse({ ...BASE, request: { kind: "embeddings", input: ["a", "b"] } })
    expect(embeddings.request?.input).toEqual(["a", "b"])
    expect(issues({ ...BASE, request: { kind: "responses", stream: true, messages: SAY } })).toEqual([])
  })

  it("refuses an embeddings request without input, with messages or streamed", () => {
    expect(issues({ ...BASE, request: { kind: "embeddings" } })).toContain("an embeddings request needs input")
    expect(issues({ ...BASE, request: { kind: "embeddings", input: ["a"], messages: SAY } })).toContain(
      "an embeddings request sends only input, never messages, tools or MCP servers",
    )
    expect(issues({ ...BASE, request: { kind: "embeddings", input: ["a"], stream: true } })).toContain(
      "an embeddings request does not stream",
    )
  })

  it("refuses chat and responses requests without messages or with input", () => {
    expect(issues({ ...BASE, request: { kind: "responses" } })).toContain("a responses request needs messages")
    expect(issues({ ...BASE, request: { messages: SAY, input: ["a"] } })).toContain(
      "only an embeddings request takes input",
    )
  })

  it("keeps embeddings and responses requests to the integration surface", () => {
    for (const surface of ["webui", "engine"])
      expect(
        issues({ ...BASE, surfaces: ["integration", surface], request: { kind: "responses", messages: SAY } }),
      ).toContain("embeddings and responses requests run only on the integration surface")
  })
})

describe("prior requests", () => {
  it("reads before items with their own count and accepted statuses, and a repeat count", () => {
    const parsed = ControlCase.Schema.parse({
      ...BASE,
      request: {
        messages: SAY,
        repeat: 3,
        before: [
          { kind: "embeddings", input: ["warm"], times: 2 },
          { messages: SAY, expectStatus: [429] },
        ],
      },
      cells: { "*": { status: [429], priorStatuses: [200, 200, 429, 200, 200] } },
    })
    expect(parsed.request?.repeat).toBe(3)
    expect(parsed.request?.before.map((item) => [item.kind, item.times, item.expectStatus])).toEqual([
      ["embeddings", 2, [200]],
      ["chat", 1, [429]],
    ])
  })

  it("checks each before item like the main request", () => {
    expect(issues({ ...BASE, request: { messages: SAY, before: [{ kind: "embeddings" }] } })).toContain(
      "an embeddings request needs input",
    )
    expect(issues({ ...BASE, request: { messages: SAY, repeat: 51 } }).length).toBeGreaterThan(0)
  })
})

describe("attachments", () => {
  it("accepts inline fixtures and remote image URLs on user messages", () => {
    const parsed = ControlCase.Schema.parse({
      ...BASE,
      request: { messages: [{ role: "user", content: "look", attachments: [PNG, REMOTE] }] },
    })
    const attachments = parsed.request?.messages[0]?.attachments ?? []
    expect(attachments.map(ControlCase.isRemoteImage)).toEqual([false, true])
  })

  it("refuses attachments on other roles, on the engine and remote URLs on the WebUI", () => {
    expect(
      issues({ ...BASE, request: { messages: [{ role: "assistant", content: "x", attachments: [PNG] }, ...SAY] } }),
    ).toContain("only user messages carry attachments")
    expect(
      issues({
        ...BASE,
        surfaces: ["engine"],
        enforcedBy: "engine",
        request: { messages: [{ role: "user", content: "x", attachments: [PNG] }] },
      }),
    ).toContain("the engine surface sends one text prompt, so an engine case may not attach files")
    expect(
      issues({
        ...BASE,
        surfaces: ["integration", "webui"],
        request: { messages: [{ role: "user", content: "x", attachments: [REMOTE] }] },
      }),
    ).toContain("the WebUI turn carries only inline attachments, so a remote image URL needs the integration surface")
    expect(
      issues({
        ...BASE,
        surfaces: ["webui"],
        request: { messages: [{ role: "user", content: "x", attachments: [PNG] }] },
      }),
    ).toEqual([])
  })

  it("refuses an unsafe file name or a malformed MIME type", () => {
    const bad = (attachment: unknown) =>
      issues({ ...BASE, request: { messages: [{ role: "user", content: "x", attachments: [attachment] }] } })
    expect(bad({ ...PNG, filename: "../etc/passwd" }).length).toBeGreaterThan(0)
    expect(bad({ ...PNG, mimeType: "image" }).length).toBeGreaterThan(0)
    expect(bad({ url: "file:///etc/passwd" }).length).toBeGreaterThan(0)
  })
})

describe("header checks", () => {
  it("accepts one matcher per header check on expectations and console steps", () => {
    const parsed = ControlCase.Schema.parse({
      ...BASE,
      request: { messages: SAY },
      steps: [
        { method: "GET", path: "/api/v1/users", expectHeaders: [{ name: "cache-control", includes: "no-store" }] },
      ],
      cells: {
        "*": {
          expectHeaders: [
            { name: "x-ellmgate-budget-warning", equals: "80" },
            { name: "x-a", absent: true },
          ],
        },
      },
    })
    expect(parsed.cells["*"]?.expectHeaders).toHaveLength(2)
    expect(
      issues({
        ...BASE,
        request: { messages: SAY },
        cells: { "*": { expectHeaders: [{ name: "x-a", equals: "1", absent: true }] } },
      }),
    ).toContain("a header check states exactly one of equals, includes or absent")
  })

  it("refuses header checks that would apply to the engine surface", () => {
    const engineCase = {
      ...BASE,
      surfaces: ["integration", "engine"],
      request: { messages: SAY },
      cells: { "*": { expectHeaders: [{ name: "x-a", absent: true }] } },
    }
    expect(issues(engineCase)).toContain(
      "the engine surface has no gateway response headers, so * may not check headers on it",
    )
    expect(
      issues({
        ...engineCase,
        cells: { "*@integration": { expectHeaders: [{ name: "x-a", absent: true }] }, "*@engine": {} },
      }),
    ).toEqual([])
    expect(
      issues({ ...engineCase, cells: { "*": { expectHeaders: [{ name: "x-a", absent: true }] }, "*@engine": {} } }),
    ).toEqual([])
    expect(
      issues({
        ...engineCase,
        cells: { community: { expectHeaders: [{ name: "x-a", absent: true }] }, "*@engine": {} },
      }),
    ).toContain("the engine surface has no gateway response headers, so community may not check headers on it")
  })
})

describe("clock steps", () => {
  it("accepts a forward ISO 8601 advance with a reason", () => {
    const parsed = ControlCase.Schema.parse({
      ...BASE,
      request: { messages: SAY },
      steps: [{ clock: { advance: "PT2H" }, reason: "let the integration key expire" }],
    })
    const step = parsed.steps[0]
    expect(step !== undefined && ControlCase.isClockStep(step) ? step.clock.advance : null).toBe("PT2H")
  })

  it("refuses a malformed advance or a missing reason", () => {
    const withStep = (step: unknown) => issues({ ...BASE, request: { messages: SAY }, steps: [step] })
    expect(withStep({ clock: { advance: "2 hours" }, reason: "let the key expire now" }).length).toBeGreaterThan(0)
    expect(withStep({ clock: { advance: "PT2H" } }).length).toBeGreaterThan(0)
  })
})

describe("declared client", () => {
  it("defaults to the WebUI and lets a WebUI case declare an engine client header", () => {
    const plain = ControlCase.Schema.parse({ ...BASE, request: { messages: SAY } })
    expect(plain.request?.declaredClient).toBe("webui")
    expect(issues({ ...BASE, surfaces: ["webui"], request: { messages: SAY, declaredClient: "tui" } })).toEqual([])
  })

  it("refuses an engine client header off the WebUI surface and an unknown client", () => {
    expect(issues({ ...BASE, surfaces: ["integration"], request: { messages: SAY, declaredClient: "tui" } })).toContain(
      "only the WebUI surface sends a declared client header, so a case that declares another client may run only on the WebUI",
    )
    expect(issues({ ...BASE, surfaces: ["webui"], request: { messages: SAY, declaredClient: "bot" } }).length).toBe(1)
  })
})

describe("sign-in time", () => {
  it("signs a principal in after the steps unless the case asks for before", () => {
    const plain = ControlCase.Schema.parse({
      ...BASE,
      principals: { member: {} },
      request: { as: "member", messages: SAY },
    })
    expect(plain.request?.signIn).toBe("after-steps")
    expect(
      issues({ ...BASE, principals: { member: {} }, request: { as: "member", signIn: "before-steps", messages: SAY } }),
    ).toEqual([])
  })

  it("refuses an early sign-in for the owner and an unknown time", () => {
    expect(issues({ ...BASE, request: { signIn: "before-steps", messages: SAY } })).toContain(
      "the owner is signed in once per run, so only a principal's request can sign in before the steps",
    )
    expect(
      issues({ ...BASE, principals: { member: {} }, request: { as: "member", signIn: "later", messages: SAY } }).length,
    ).toBe(1)
  })
})

describe("WebUI turn selections", () => {
  const request = {
    messages: SAY,
    personaName: "conformance-picked",
    skillNames: ["conformance-skill"],
    declarativePluginNames: ["conformance-plugin"],
  }

  it("takes a persona, skills and declarative plugins on a WebUI-only case", () => {
    const parsed = ControlCase.Schema.parse({ ...BASE, surfaces: ["webui"], request })
    expect(parsed.request?.personaName).toBe("conformance-picked")
    expect(parsed.request?.skillNames).toEqual(["conformance-skill"])
    expect(parsed.request?.declarativePluginNames).toEqual(["conformance-plugin"])
  })

  it("refuses them on any surface but the WebUI", () => {
    expect(issues({ ...BASE, surfaces: ["webui", "integration"], request })).toContain(
      "only the WebUI turn names a persona, skills or declarative plugins, so a case that sets them may run only on the WebUI",
    )
    expect(issues({ ...BASE, surfaces: ["engine"], request: { messages: SAY, skillNames: ["a"] } })).not.toEqual([])
  })
})

describe("engine turn options", () => {
  it("accepts a model-less turn with a variant and approval replies on the engine surface", () => {
    const parsed = ControlCase.Schema.parse({
      ...BASE,
      surfaces: ["engine"],
      request: { messages: SAY, engineTurn: { omitModel: true, variant: "high", approvalReplies: ["always"] } },
    })
    expect(parsed.request?.engineTurn).toEqual({
      omitModel: true,
      omitAgent: false,
      variant: "high",
      approvalReplies: ["always"],
      stepsAfterFirstApproval: [],
    })
  })

  it("takes console and refresh steps to run after the first approval reply", () => {
    const parsed = ControlCase.Schema.parse({
      ...BASE,
      surfaces: ["engine"],
      request: {
        messages: SAY,
        engineTurn: {
          stepsAfterFirstApproval: [{ method: "PATCH", path: "/api/v1/policies/x", body: {} }, { refresh: "engine" }],
        },
      },
    })
    expect(parsed.request?.engineTurn?.stepsAfterFirstApproval).toHaveLength(2)
    expect(
      issues({
        ...BASE,
        surfaces: ["engine"],
        request: { messages: SAY, engineTurn: { stepsAfterFirstApproval: [{ waitMs: 5, reason: "not a turn step" }] } },
      }),
    ).not.toEqual([])
  })

  it("refuses engine turn options on any other surface", () => {
    expect(
      issues({ ...BASE, surfaces: ["engine", "webui"], request: { messages: SAY, engineTurn: { variant: "low" } } }),
    ).toContain(
      "only the engine surface takes engine turn options, so a case that sets them may run only on the engine",
    )
  })

  it("refuses an approval reply the engine API does not know", () => {
    expect(
      issues({
        ...BASE,
        surfaces: ["engine"],
        request: { messages: SAY, engineTurn: { approvalReplies: ["forever"] } },
      }),
    ).not.toEqual([])
  })
})

describe("system override", () => {
  it("sends a system override on a WebUI chat turn or as Responses instructions on the integration surface", () => {
    const webui = ControlCase.Schema.parse({
      ...BASE,
      surfaces: ["webui"],
      request: { messages: SAY, systemOverride: "Be brief." },
    })
    expect(webui.request?.systemOverride).toBe("Be brief.")
    const responses = ControlCase.Schema.parse({
      ...BASE,
      surfaces: ["integration"],
      request: { kind: "responses", messages: SAY, systemOverride: "Be brief." },
    })
    expect(responses.request?.systemOverride).toBe("Be brief.")
  })

  it("refuses a system override the surface or the request kind cannot carry", () => {
    expect(issues({ ...BASE, surfaces: ["engine"], request: { messages: SAY, systemOverride: "x" } })).toContain(
      "the engine surface sends one user prompt and the Chat Completions wire has no system override field, so only a WebUI turn or a Responses request carries one",
    )
    expect(issues({ ...BASE, surfaces: ["integration"], request: { messages: SAY, systemOverride: "x" } })).toContain(
      "the engine surface sends one user prompt and the Chat Completions wire has no system override field, so only a WebUI turn or a Responses request carries one",
    )
    expect(
      issues({
        ...BASE,
        surfaces: ["integration"],
        request: { kind: "embeddings", input: ["a"], systemOverride: "x" },
      }),
    ).toContain("an embeddings request sends only input, never a system override")
  })
})
