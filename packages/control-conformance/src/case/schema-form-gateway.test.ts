import { describe, expect, it } from "bun:test"
import { formReplyFailures } from "../console/steps"
import { HeaderCheck } from "./header-check"
import { ControlCase } from "./schema"

const BASE = {
  id: "scratch.wiki.case",
  title: "t",
  control: "c",
  proves: ["x.c"],
  enforcedBy: "gateway",
  covers: ["packages/admin-console/src/routes/wiki/**"],
  cells: { "*": {} },
}

const TURN = { messages: [{ role: "user", content: "How do we deploy?" }] }
const FORM = { form: "/wiki/operations/runtime?/setMode", fields: { mode: "enabled" } }
const GATEWAY = { gateway: "GET", path: "/api/v1/wiki/retrieval?query=deploy" }

function issues(value: unknown): string[] {
  const parsed = ControlCase.Schema.safeParse(value)
  return parsed.success ? [] : parsed.error.issues.map((issue) => issue.message)
}

describe("form and gateway step fields", () => {
  it("accepts form action steps on any surface and parses their defaults", () => {
    const parsed = ControlCase.Schema.parse({ ...BASE, surfaces: ["engine"], steps: [FORM], request: TURN })
    const step = parsed.steps[0]
    expect(step !== undefined && ControlCase.isFormStep(step) ? [step.as, step.expectType] : null).toEqual([
      "owner",
      "success",
    ])
  })

  it("accepts only console wiki and licence form actions", () => {
    expect(
      issues({ ...BASE, surfaces: ["webui"], steps: [{ ...FORM, form: "/settings?/save" }], request: TURN }),
    ).not.toEqual([])
    expect(
      issues({ ...BASE, surfaces: ["webui"], steps: [{ ...FORM, form: "/license/x?/activate" }], request: TURN }),
    ).not.toEqual([])
    expect(
      issues({ ...BASE, surfaces: ["webui"], steps: [{ ...FORM, form: "/wiki/policy" }], request: TURN }),
    ).not.toEqual([])
    expect(
      issues({
        ...BASE,
        surfaces: ["webui"],
        steps: [{ ...FORM, form: "/wiki/policy?/provisionSubject" }],
        request: TURN,
      }),
    ).toEqual([])
  })

  it("posts a licence form action only as a declared principal, never as the owner", () => {
    const licence = { form: "/license?/deactivate", expectType: "failure", expectStatus: [403] }
    const principals = { reader: {} }
    expect(issues({ ...BASE, surfaces: ["console-api"], principals, steps: [{ ...licence, as: "reader" }] })).toEqual(
      [],
    )
    expect(issues({ ...BASE, surfaces: ["console-api"], steps: [licence] })).toContain(
      "a licence form action acts as a principal; the owner changes the licence with a licence step",
    )
  })

  it("restores the cell licence after a case that posts a licence form action", () => {
    const parsed = ControlCase.Schema.parse({
      ...BASE,
      surfaces: ["console-api"],
      principals: { reader: {} },
      steps: [{ form: "/license?/activate", as: "reader", expectType: "failure" }],
    })
    expect(parsed.steps.some(ControlCase.changesLicence)).toBe(true)
    expect(
      ControlCase.Schema.parse({ ...BASE, surfaces: ["webui"], steps: [FORM], request: TURN }).steps.some(
        ControlCase.changesLicence,
      ),
    ).toBe(false)
  })

  it("runs gateway steps only on the webui surface alone", () => {
    expect(issues({ ...BASE, surfaces: ["webui"], steps: [GATEWAY] })).toEqual([])
    expect(issues({ ...BASE, surfaces: ["webui", "engine"], steps: [GATEWAY], request: TURN })).toContain(
      "gateway steps act as a signed-in WebUI caller and need the webui surface alone",
    )
    expect(
      issues({ ...BASE, surfaces: ["webui"], steps: [{ ...GATEWAY, path: "/internal/v1/gateway/sections" }] }),
    ).not.toEqual([])
  })

  it("lets an engine case read the gateway as the owner's WebUI sign-in, and only as the owner", () => {
    const engineStep = { engine: "GET", path: "/api/v1/sessions" }
    expect(issues({ ...BASE, surfaces: ["engine"], steps: [engineStep, GATEWAY] })).toEqual([])
    expect(
      issues({ ...BASE, surfaces: ["engine"], principals: { reader: {} }, steps: [{ ...GATEWAY, as: "reader" }] }),
    ).toContain("a gateway step in an engine case acts as the owner, whose WebUI sign-in shares the owner's gateway sessions with the owner's engine")
  })

  it("runs a gateway step with an integration key on the integration surface alone", () => {
    const keyed = { gateway: "GET", path: "/v1/models", key: "default" }
    expect(issues({ ...BASE, surfaces: ["integration"], steps: [keyed] })).toEqual([])
    expect(issues({ ...BASE, surfaces: ["integration", "webui"], steps: [keyed], request: TURN })).toContain(
      "gateway steps with an integration key call as that key and need the integration surface alone",
    )
    expect(issues({ ...BASE, surfaces: ["webui"], steps: [{ ...GATEWAY, path: "/v1/models" }] })).toContain(
      "a WebUI gateway step calls only /api/v1/ routes",
    )
    expect(issues({ ...BASE, surfaces: ["integration"], steps: [{ ...keyed, as: "reader" }] })).not.toEqual([])
  })

  it("refuses a gateway or form step acting as an undeclared principal", () => {
    expect(issues({ ...BASE, surfaces: ["webui"], steps: [{ ...GATEWAY, as: "reader" }] })).toContain(
      "the case acts as reader, which it does not declare",
    )
    expect(issues({ ...BASE, surfaces: ["webui"], steps: [{ ...FORM, as: "reader" }], request: TURN })).toContain(
      "the case acts as reader, which it does not declare",
    )
  })

  it("sends tool preferences only from the WebUI", () => {
    const request = { ...TURN, toolPreferences: { web_fetch: false } }
    expect(issues({ ...BASE, surfaces: ["webui"], request })).toEqual([])
    expect(issues({ ...BASE, surfaces: ["webui", "integration"], request })).toContain(
      "only the WebUI turn sends tool preferences, so a case that sets them may run only on the WebUI",
    )
  })
})

describe("form action replies", () => {
  const step = ControlCase.FormStep.parse({ ...FORM, expectStatus: [200], expectDataIncludes: ["saved"] })
  const result = (body: unknown) => ({ status: 200, body, location: null, errorCode: null, headers: HeaderCheck.NONE })

  it("passes a success reply that holds the expected text", () => {
    expect(
      formReplyFailures(step, result({ type: "success", status: 200, data: '[{"saved":1}]' }), (text) => text),
    ).toEqual([])
  })

  it("reports a failure reply, a wrong status, missing text and a reply that is not an action reply", () => {
    expect(formReplyFailures(step, result({ type: "failure", status: 403, data: "[]" }), (text) => text)).toHaveLength(
      3,
    )
    expect(formReplyFailures(step, result("<html>"), (text) => text)[0]).toContain("without an action reply")
  })
})
