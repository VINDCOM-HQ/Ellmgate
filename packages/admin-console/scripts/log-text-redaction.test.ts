import { describe, expect, it } from "bun:test"
import { credentialUrl } from "@vindcom/platform-core/testing/credential-fixtures"
import { redactText, sanitizeErrorText } from "./log-text-redaction"

describe("baseline credential URL fallbacks", () => {
  it("redacts userinfo passwords, including ones that contain @, with the Community floor", () => {
    const idp = { scheme: "https", user: "admin", host: "idp.example", path: "/cb" }
    expect(
      redactText(
        credentialUrl({ scheme: "postgres", user: "app", password: "S3cret-pw", host: "db", port: 5432, path: "/x" }),
      ),
    ).not.toContain("S3cret-pw")
    expect(redactText(credentialUrl({ ...idp, password: "p@ss@w0rd" }))).not.toContain("w0rd")
    expect(redactText(credentialUrl({ ...idp, password: `${"p".repeat(200)}9` }))).not.toContain("ppppp")
  })

  it("does not redact ordinary URLs", () => {
    for (const text of [
      "see https://mastodon.social/@user and https://idp.example/a?x=1",
      "open https://example.com:8443 then mail ops at corp now",
    ]) {
      expect(redactText(text)).toBe(text)
    }
  })
})

describe("Failing row values spanning lines", () => {
  it("redacts the whole multi-line value", () => {
    const text = sanitizeErrorText("Failing row contains (1, first line\nsecond hush line, now).")
    expect(text).not.toContain("hush")
    expect(text).not.toContain("second")
    expect(text).toContain("Failing row contains ([VALUE REDACTED])")
  })
})
