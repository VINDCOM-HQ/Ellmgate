import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { SecretScan } from "@vindcom/platform-core/security/secret-scan"
import { connectionString, credentialUrl } from "@vindcom/platform-core/testing/credential-fixtures"
import { HOSTILE_INPUTS, MUST_KEEP, MUST_REDACT } from "@vindcom/platform-core/testing/secret-scan-cases"
import { redactText } from "../../../scripts/log-safety"

const ADO_CONNECTION_STRING = connectionString(
  [
    ["Server", "db"],
    ["Uid", "sa"],
    ["Pwd", "S3cret!"],
  ],
  { terminated: true },
)

const SAMPLES: Readonly<Record<string, { readonly text: string; readonly secret: string }>> = {
  private_key: {
    text: "-----BEGIN RSA PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END RSA PRIVATE KEY-----",
    secret: "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC",
  },
  anthropic_key: { text: "key sk-ant-abcdefghijklmnopqrstuv", secret: "abcdefghijklmnopqrstuv" },
  openai_key: { text: "key sk-proj-abcdefghijklmnopqrstuvwx", secret: "abcdefghijklmnopqrstuvwx" },
  github_token: { text: `tok ghp_${"a".repeat(36)}`, secret: "a".repeat(36) },
  github_pat: { text: `tok github_pat_${"b".repeat(40)}`, secret: "b".repeat(40) },
  gitlab_pat: { text: "tok glpat-abcdefghijklmnopqrst", secret: "abcdefghijklmnopqrst" },
  slack_token: { text: "tok xoxb-1234567890-abcdef", secret: "1234567890-abcdef" },
  aws_access_key: { text: "id AKIAABCDEFGHIJKLMNOP", secret: "ABCDEFGHIJKLMNOP" },
  google_api_key: { text: `k AIza${"c".repeat(35)}`, secret: "c".repeat(35) },
  stripe_key: { text: "k sk_live_abcdefghijklmnop", secret: "abcdefghijklmnop" },
  jwt: {
    text: "t eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk",
    secret: "dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk",
  },
  connection_string_credentials: {
    text: credentialUrl({ scheme: "postgres", user: "app", password: "s3cretpw", host: "db", path: "/x" }),
    secret: "s3cretpw",
  },
  url_credentials: {
    text: credentialUrl({ scheme: "https", user: "alice", password: "hunter2", host: "idp.example", path: "/cb" }),
    secret: "hunter2",
  },
  assigned_password: { text: "login password=hunter2 ok", secret: "hunter2" },
  bearer_token: {
    text: "sent Bearer abcdefghijklmnopqrstuvwxyz0123 upstream",
    secret: "abcdefghijklmnopqrstuvwxyz0123",
  },
  assigned_secret: { text: "client_secret=abcdefghijkl1234", secret: "abcdefghijkl1234" },
  auth_header: { text: "Authorization: Basic dXNlcjpwYXNz", secret: "dXNlcjpwYXNz" },
  cookie_header: { text: "Cookie: session=abc123", secret: "abc123" },
  connection_string_password: { text: ADO_CONNECTION_STRING, secret: "S3cret!" },
  cli_secret_flag: { text: "mysql --password hunter2!", secret: "hunter2!" },
  enrollment_token: { text: "token egt_0f3a9c.QmFzZTY0U2VjcmV0VmFsdWU", secret: "QmFzZTY0U2VjcmV0VmFsdWU" },
  integration_key: { text: "key igk_0123456789abcdef0123456789abcdef", secret: "0123456789abcdef0123456789abcdef" },
}

describe("boot baseline parity with SecretScan", () => {
  it("has a sample for every SecretScan rule type", () => {
    expect([...SecretScan.TYPES].sort()).toEqual(Object.keys(SAMPLES).sort())
  })

  for (const [type, sample] of Object.entries(SAMPLES)) {
    it(`SecretScan detects ${type} and the dependency-free baseline also removes it`, () => {
      expect(Object.keys(SecretScan.redact(sample.text).counts)).toContain(type)
      expect(redactText(sample.text)).not.toContain(sample.secret)
    })
  }
})

describe("boot baseline agrees with SecretScan on the shared both-directions case table", () => {
  for (const { text, leaks } of MUST_REDACT) {
    it(`baseline redacts: ${text.slice(0, 60)}`, () => {
      const redacted = redactText(text)
      for (const leak of leaks) expect(redacted).not.toContain(leak)
    })
  }

  for (const text of MUST_KEEP) {
    it(`baseline keeps: ${text.slice(0, 60)}`, () => {
      expect(redactText(text)).toBe(text)
    })
  }

  it("stays linear on the shared hostile inputs", () => {
    const started = performance.now()
    for (const input of HOSTILE_INPUTS) redactText(input)
    expect(performance.now() - started).toBeLessThan(250)
  })
})

describe("vendored SecretScan used by the boot path", () => {
  const vendored = ["secret-scan.ts", "pan-detect.ts"]
  for (const file of vendored) {
    it(`scripts/vendor/platform-core/security/${file} is byte-identical to platform-core (copy it after changing the source)`, () => {
      const source = readFileSync(join(import.meta.dir, "../../../../platform-core/src/security", file), "utf8")
      const copy = readFileSync(join(import.meta.dir, "../../../scripts/vendor/platform-core/security", file), "utf8")
      expect(copy).toBe(source)
    })
  }

  it("the baseline actually runs the vendored rules", () => {
    expect(redactText(ADO_CONNECTION_STRING)).toContain("[REDACTED:connection_string_password]")
  })
})
