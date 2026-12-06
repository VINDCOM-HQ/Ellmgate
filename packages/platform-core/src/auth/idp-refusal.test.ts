import { describe, expect, test } from "bun:test"
import path from "path"
import z from "zod"
import { CommunityToken } from "./community-token"
import { IdpRefusal } from "./idp-refusal"

const Fixture = z.object({
  responses: z.array(
    z.object({
      name: z.string(),
      source: IdpRefusal.Source,
      status: z.number().int().nullable(),
      body: z.string().nullable(),
      expected: IdpRefusal.Verdict,
    }),
  ),
  messages: z.array(
    z.object({ name: z.string(), source: IdpRefusal.Source, message: z.string(), expected: IdpRefusal.Verdict }),
  ),
})

const fixture = Fixture.parse(
  await Bun.file(path.join(import.meta.dir, "../../test/fixtures/auth/idp-refusal-cases.json")).json(),
)

describe("IdpRefusal.classify", () => {
  test("covers refusals and non-refusals", () => {
    expect(fixture.responses.some((entry) => entry.expected === "idp_refused")).toBe(true)
    expect(fixture.responses.some((entry) => entry.expected === "other")).toBe(true)
  })
  for (const entry of fixture.responses) {
    test(entry.name, () => {
      expect(IdpRefusal.classify(entry.source, { status: entry.status, body: entry.body })).toBe(entry.expected)
    })
  }
})

describe("IdpRefusal.classifyMessage", () => {
  for (const entry of fixture.messages) {
    test(entry.name, () => {
      expect(IdpRefusal.classifyMessage(entry.source, entry.message)).toBe(entry.expected)
    })
  }

  test("covers both sources", () => {
    for (const source of IdpRefusal.Source.options) {
      expect(fixture.responses.some((entry) => entry.source === source && entry.expected === "idp_refused")).toBe(true)
    }
  })

  test("an enterprise error is classified through its message, a Community one through its typed rejection", () => {
    const entra = JSON.stringify({ error: "invalid_grant", error_description: "AADSTS50057: disabled" })
    const refused = JSON.stringify({
      error: IdpRefusal.CONSOLE_REFUSAL_ERROR,
      error_description: IdpRefusal.consoleReasonText("account_refused"),
      reason: "account_refused",
    })
    expect(IdpRefusal.classifyError("enterprise", new Error(`Token refresh failed: 400 - ${entra}`))).toBe(
      "idp_refused",
    )
    expect(IdpRefusal.classifyError("enterprise", new Error(`Token refresh failed: 400 - ${refused}`))).toBe("other")
    expect(IdpRefusal.classifyError("enterprise", "Token refresh request failed")).toBe("other")
    expect(IdpRefusal.classifyError("enterprise", { message: 7 })).toBe("other")
    expect(
      IdpRefusal.classifyError(
        "community",
        new CommunityToken.RefreshRejected(400, IdpRefusal.CONSOLE_REFUSAL_ERROR, "account_refused"),
      ),
    ).toBe("idp_refused")
    expect(IdpRefusal.classifyError("community", new CommunityToken.RefreshRejected(400, "invalid_grant", null))).toBe(
      "other",
    )
    expect(
      IdpRefusal.classifyError(
        "community",
        new CommunityToken.RefreshRejected(503, IdpRefusal.CONSOLE_REFUSAL_ERROR, "account_refused"),
      ),
    ).toBe("other")
    expect(IdpRefusal.classifyError("community", new Error(`Community token refresh failed: 400 - ${refused}`))).toBe(
      "other",
    )
    expect(
      IdpRefusal.classifyError(
        "enterprise",
        new CommunityToken.RefreshRejected(400, IdpRefusal.CONSOLE_REFUSAL_ERROR, "account_refused"),
      ),
    ).toBe("other")
  })

  test("a typed enterprise token endpoint rejection is classified from its status and body", () => {
    const entra = JSON.stringify({ error: "invalid_grant", error_description: "AADSTS50105: not assigned" })
    const rejection = (status: number, body: string) =>
      Object.assign(new Error("Token refresh failed: 400 invalid_grant"), {
        name: IdpRefusal.TOKEN_ENDPOINT_REJECTED_NAME,
        status,
        body,
      })
    expect(IdpRefusal.classifyError("enterprise", rejection(400, entra))).toBe("idp_refused")
    expect(IdpRefusal.classifyError("enterprise", rejection(503, entra))).toBe("other")
    expect(IdpRefusal.classifyError("enterprise", rejection(400, '{"error":"invalid_grant"}'))).toBe("other")
    expect(IdpRefusal.classifyError("community", rejection(400, entra))).toBe("other")
    const consoleRefusal = JSON.stringify({ error: "access_denied", reason: "account_refused" })
    expect(IdpRefusal.classifyError("community", rejection(400, consoleRefusal))).toBe("idp_refused")
    expect(IdpRefusal.classifyError("enterprise", rejection(400, consoleRefusal))).toBe("other")
  })

  test("an oversized body is never parsed", () => {
    const padded = `{"error":"invalid_grant","error_description":"${"x".repeat(IdpRefusal.MAX_BODY_LENGTH)}"}`
    expect(IdpRefusal.classify("community", { status: 400, body: padded })).toBe("other")
  })
})
