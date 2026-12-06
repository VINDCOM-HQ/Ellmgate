import { describe, expect, it } from "bun:test"
import { bindSecret, newScope, renderText, renderValue, secretValues } from "./render"
import { SYNTHETIC_KINDS, synthesise } from "./synthetic"

describe("renderValue", () => {
  it("replaces model, capture and synthetic tokens through nested values", () => {
    const scope = newScope({ primary: "openai:conformance-primary" })
    scope.captures.set("keyId", "k-1")
    const rendered = renderValue(
      { model: "{{model:primary}}", path: ["/keys/{{capture:keyId}}"], secret: "use {{synthetic:aws_access_key}} now" },
      scope,
    )
    expect(rendered).toEqual({
      model: "openai:conformance-primary",
      path: ["/keys/k-1"],
      secret: `use ${scope.synthetic.get("aws_access_key")} now`,
    })
  })

  it("renders a model alias's provider and model id on their own", () => {
    const scope = newScope({ advisor: "openai-compatible:conformance-advisor" })
    expect(renderText("{{model:advisor.providerId}}", scope)).toBe("openai-compatible")
    expect(renderText("{{model:advisor.modelId}}", scope)).toBe("conformance-advisor")
    expect(() => renderText("{{model:advisor.label}}", scope)).toThrow("unknown model field")
    expect(() => renderText("{{model:missing.modelId}}", scope)).toThrow("unknown model alias")
  })

  it("keeps one synthetic value per name within a scope and a fresh one per suffix", () => {
    const scope = newScope({})
    const first = renderText("{{synthetic:github_pat}}", scope)
    expect(renderText("{{synthetic:github_pat}}", scope)).toBe(first)
    expect(renderText("{{synthetic:github_pat#2}}", scope)).not.toBe(first)
    expect(secretValues(scope)).toHaveLength(2)
  })

  it("renders the owner's password as a secret bound value and refuses it when unbound", () => {
    const scope = newScope({})
    expect(() => renderText("{{owner:password}}", scope)).toThrow("nothing is known as owner:password")
    bindSecret(scope, "owner", "password", "owner-secret-value")
    expect(renderValue({ password: "{{owner:password}}" }, scope)).toEqual({ password: "owner-secret-value" })
    expect([...scope.secrets.values()]).toContain("owner-secret-value")
  })

  it("refuses unknown namespaces, aliases, captures and kinds", () => {
    const scope = newScope({})
    expect(() => renderText("{{env:HOME}}", scope)).toThrow("unknown template namespace")
    expect(() => renderText("{{model:primary}}", scope)).toThrow("unknown model alias")
    expect(() => renderText("{{capture:token}}", scope)).toThrow("nothing was captured")
    expect(() => renderText("{{synthetic:password}}", scope)).toThrow("unknown synthetic kind")
  })
})

describe("synthesise", () => {
  it("produces provider-shaped values that differ per call", () => {
    expect(synthesise("aws_access_key")).toMatch(/^AKIA[A-Z2-7]{16}$/)
    expect(synthesise("github_pat")).toMatch(/^ghp_[A-Za-z0-9]{36}$/)
    expect(synthesise("openai_key")).toMatch(/^sk-proj-[A-Za-z0-9_-]{48}$/)
    expect(synthesise("anthropic_key")).toMatch(/^sk-ant-api03-[A-Za-z0-9_-]{93}AA$/)
    for (const kind of SYNTHETIC_KINDS) expect(synthesise(kind)).not.toBe(synthesise(kind))
  })
})
