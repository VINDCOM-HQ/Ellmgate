import { describe, expect, test } from "bun:test"
import { credentialUrl } from "@vindcom/platform-core/testing/credential-fixtures"
import { readMcpProviderDocumentationUrl } from "./mcp-provider-documentation"

const GITHUB_GUIDE =
  "https://docs.github.com/apps/creating-github-apps/registering-a-github-app/registering-a-github-app"

describe("readMcpProviderDocumentationUrl — an untrusted URL a third party wrote", () => {
  test("keeps the HTTPS guide a provider advertises", () => {
    expect(readMcpProviderDocumentationUrl(GITHUB_GUIDE)).toBe(GITHUB_GUIDE)
  })

  test("refuses a javascript: scheme, which is the whole reason this function exists", () => {
    expect(readMcpProviderDocumentationUrl("javascript:alert(document.domain)")).toBeNull()
    expect(readMcpProviderDocumentationUrl("JavaScript:alert(1)")).toBeNull()
    expect(readMcpProviderDocumentationUrl("  javascript:alert(1)  ")).toBeNull()
  })

  test("refuses a data: scheme", () => {
    expect(readMcpProviderDocumentationUrl("data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==")).toBeNull()
    expect(readMcpProviderDocumentationUrl("data:text/html,<script>alert(1)</script>")).toBeNull()
  })

  test("refuses a string that is not a URL at all", () => {
    for (const value of ["", "   ", "not a url at all", "docs.github.com", "//docs.github.com", "/apps/register"]) {
      expect(readMcpProviderDocumentationUrl(value)).toBeNull()
    }
  })

  test("refuses every scheme but HTTPS, so no plaintext or exotic handler is ever linked", () => {
    for (const value of [
      "http://docs.example.com/guide",
      "file:///etc/passwd",
      "vbscript:msgbox(1)",
      "ftp://docs.example.com/guide",
      "blob:https://docs.example.com/1234",
    ]) {
      expect(readMcpProviderDocumentationUrl(value)).toBeNull()
    }
  })

  test("refuses anything that is not a string, however the metadata was shaped", () => {
    for (const value of [null, undefined, 42, true, { href: GITHUB_GUIDE }, [GITHUB_GUIDE]]) {
      expect(readMcpProviderDocumentationUrl(value)).toBeNull()
    }
  })

  test("refuses credentials smuggled into the authority, which no documentation link needs", () => {
    expect(readMcpProviderDocumentationUrl("https://docs.github.com@evil.example.net/guide")).toBeNull()
    expect(
      readMcpProviderDocumentationUrl(
        credentialUrl({ scheme: "https", user: "user", password: "secret", host: "docs.example.com", path: "/guide" }),
      ),
    ).toBeNull()
  })

  test("refuses an absurdly long value rather than pushing it at the browser", () => {
    expect(readMcpProviderDocumentationUrl(`https://docs.example.com/${"a".repeat(2100)}`)).toBeNull()
  })

  test("returns the parsed form, so nothing but a normalised absolute URL reaches a template", () => {
    const encoded = readMcpProviderDocumentationUrl('https://docs.example.com/guide?q="onmouseover=alert(1)')
    expect(encoded).toBe("https://docs.example.com/guide?q=%22onmouseover=alert(1)")
    expect(encoded).not.toContain('"')
    expect(readMcpProviderDocumentationUrl("  https://docs.example.com/guide  ")).toBe("https://docs.example.com/guide")
    expect(readMcpProviderDocumentationUrl("https:/\\docs.example.com")).toBe("https://docs.example.com/")
  })
})
