import { describe, expect, it } from "bun:test"
import { parseTemplate, renderString, renderJson, TemplateError } from "./template"

describe("parseTemplate", () => {
  it("splits literals and interpolations", () => {
    const segs = parseTemplate("a {{ input.x }} b")
    expect(segs.map((s) => s.kind)).toEqual(["literal", "interpolation", "literal"])
  })

  it("parses dotted paths and filters", () => {
    const segs = parseTemplate('{{ input.user.id | default:"none" }}')
    const interp = segs[0]
    if (interp?.kind !== "interpolation") throw new Error("expected an interpolation segment")
    expect(interp.path).toEqual(["input", "user", "id"])
    expect(interp.filters).toEqual([{ name: "default", arg: "none" }])
  })

  it("rejects forbidden path segments", () => {
    expect(() => parseTemplate("{{ input.__proto__ }}")).toThrow(TemplateError)
    expect(() => parseTemplate("{{ constructor.x }}")).toThrow(TemplateError)
  })

  it("rejects invalid path characters (no code execution surface)", () => {
    expect(() => parseTemplate("{{ input['x'] }}")).toThrow(TemplateError)
    expect(() => parseTemplate("{{ 1+1 }}")).toThrow(TemplateError)
    expect(() => parseTemplate("{{ input.x.__class__ }}")).not.toThrow()
  })

  it("rejects unknown filters", () => {
    expect(() => parseTemplate("{{ input.x | exec }}")).toThrow(TemplateError)
  })
})

describe("renderString text mode", () => {
  const ctx = { input: { name: "Ada", empty: "" }, config: { base: "https://api.example.com" } }

  it("substitutes values", () => {
    expect(renderString("Hello {{ input.name }}", ctx)).toBe("Hello Ada")
  })

  it("renders missing paths as empty", () => {
    expect(renderString("x={{ input.missing }}", ctx)).toBe("x=")
  })

  it("applies default filter on empty", () => {
    expect(renderString('{{ input.empty | default:"fallback" }}', ctx)).toBe("fallback")
  })

  it("applies lower/upper/trim", () => {
    expect(renderString("{{ input.name | upper }}", ctx)).toBe("ADA")
    expect(renderString("{{ input.name | lower }}", ctx)).toBe("ada")
  })
})

describe("renderString header mode strips injection", () => {
  it("removes control chars that enable header splitting, keeps printable value", () => {
    const ctx = { input: { evil: "value\r\nX-Injected: 1" } }
    const rendered = renderString("{{ input.evil }}", ctx, "header")
    expect(rendered).not.toContain("\r")
    expect(rendered).not.toContain("\n")
    expect(rendered).toBe("valueX-Injected: 1")
  })

  it("strips NUL and other control chars", () => {
    const ctx = { input: { evil: "a\x00b\x01c\x7f" } }
    expect(renderString("{{ input.evil }}", ctx, "header")).toBe("abc")
  })
})

describe("renderString url mode encodes", () => {
  it("percent-encodes interpolated values", () => {
    const ctx = { input: { q: "a b&c=d/../x" } }
    const rendered = renderString("https://x/search?q={{ input.q }}", ctx, "url")
    expect(rendered).toBe("https://x/search?q=a%20b%26c%3Dd%2F..%2Fx")
  })

  it("does not double-encode when urlencode filter used", () => {
    const ctx = { input: { q: "a b" } }
    const rendered = renderString("{{ input.q | urlencode }}", ctx, "url")
    expect(rendered).toBe("a%20b")
  })

  it("blocks path traversal by encoding slashes", () => {
    const ctx = { input: { id: "../../admin" } }
    const rendered = renderString("https://x/items/{{ input.id }}", ctx, "url")
    expect(rendered).not.toContain("../")
    expect(rendered).toContain("%2F")
  })
})

describe("renderJson typed substitution and escaping", () => {
  const ctx = { input: { count: 5, active: true, note: 'has "quotes" and \\ backslash' } }

  it("preserves scalar types for single interpolations", () => {
    const out = renderJson({ n: "{{ input.count }}", b: "{{ input.active }}" }, ctx)
    expect(out).toEqual({ n: 5, b: true })
  })

  it("escaping is handled by JSON serialization, not manual", () => {
    const out = renderJson({ note: "{{ input.note }}" }, ctx)
    expect(JSON.parse(JSON.stringify(out))).toEqual({ note: 'has "quotes" and \\ backslash' })
  })

  it("renders mixed templates as strings", () => {
    const out = renderJson({ label: "id-{{ input.count }}" }, ctx)
    expect(out).toEqual({ label: "id-5" })
  })

  it("drops forbidden object keys", () => {
    const out = renderJson({ __proto__: "x", ok: "{{ input.count }}" }, ctx)
    expect(Object.keys(out as object)).toEqual(["ok"])
  })

  it("missing single interpolation becomes null", () => {
    const out = renderJson({ v: "{{ input.nope }}" }, ctx)
    expect(out).toEqual({ v: null })
  })

  it("recurses arrays and nested objects", () => {
    const out = renderJson({ list: ["{{ input.count }}", { inner: "{{ input.active }}" }] }, ctx)
    expect(out).toEqual({ list: [5, { inner: true }] })
  })
})
