import { describe, expect, test } from "bun:test"
import { escapeAttribute, externalLinkHtml, safeHref } from "./links"

describe("safeHref", () => {
  test("keeps web, mail and phone links", () => {
    expect(safeHref("https://example.com/a?b=1")).toBe("https://example.com/a?b=1")
    expect(safeHref(" HTTP://example.com ")).toBe("HTTP://example.com")
    expect(safeHref("mailto:support@example.com")).toBe("mailto:support@example.com")
    expect(safeHref("tel:+61000000000")).toBe("tel:+61000000000")
  })

  test("keeps fragments and same-origin paths", () => {
    expect(safeHref("#section")).toBe("#section")
    expect(safeHref("/docs/page")).toBe("/docs/page")
  })

  test("blocks script and data schemes", () => {
    expect(safeHref("javascript:alert(1)")).toBe("#")
    expect(safeHref("JaVaScRiPt:alert(1)")).toBe("#")
    expect(safeHref("data:text/html;base64,PHNjcmlwdD4=")).toBe("#")
    expect(safeHref("vbscript:msgbox")).toBe("#")
  })

  test("blocks protocol-relative and scheme-less links", () => {
    expect(safeHref("//evil.example")).toBe("#")
    expect(safeHref("relative/path")).toBe("#")
  })

  test("blocks empty and non-string input", () => {
    expect(safeHref("")).toBe("#")
    expect(safeHref("   ")).toBe("#")
    expect(safeHref(undefined)).toBe("#")
  })
})

describe("escapeAttribute", () => {
  test("escapes every attribute-breaking character", () => {
    expect(escapeAttribute(`"'<>&`)).toBe("&#34;&#39;&#60;&#62;&#38;")
  })
})

describe("externalLinkHtml", () => {
  test("renders a safe external link with an escaped title", () => {
    expect(externalLinkHtml("https://example.com", "Example", 'a"b')).toBe(
      '<a href="https://example.com" title="a&#34;b" class="external-link" target="_blank" rel="noopener noreferrer">Example</a>',
    )
  })

  test("neutralises unsafe targets", () => {
    expect(externalLinkHtml("javascript:alert(1)", "x")).toContain('href="#"')
  })
})
