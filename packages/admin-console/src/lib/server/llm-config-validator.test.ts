import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { assertSafeOutboundUrl, validateProviderConfig } from "./llm-config-validator"

function issueText(run: () => unknown): string {
  try {
    run()
  } catch (error) {
    if (error instanceof ApiError) return `${error.status} ${error.code ?? ""} ${JSON.stringify(error.details ?? {})}`
    throw error
  }
  return "did not throw"
}

const ALLOWLIST = "ENTERPRISE_SSRF_ALLOWLIST_HOSTS"
const OUTBOUND = "ELLMGATE_OUTBOUND_ALLOWLIST"
const VALIDATOR_ENV = [ALLOWLIST, OUTBOUND] as const
let savedValidatorEnv: ReadonlyMap<string, string | undefined> = new Map()

beforeEach(() => {
  savedValidatorEnv = new Map(VALIDATOR_ENV.map((name) => [name, process.env[name]]))
  for (const name of VALIDATOR_ENV) delete process.env[name]
})

afterEach(() => {
  for (const [name, value] of savedValidatorEnv) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})

describe("validator environment isolation", () => {
  test("starts every test with no operator allowlist, whatever the developer .env sets", () => {
    for (const name of VALIDATOR_ENV) expect(process.env[name]).toBeUndefined()
  })
})

describe("validateProviderConfig — gateway routability gate", () => {
  const supported = [
    "openai",
    "openai-compatible",
    "ollama",
    "groq",
    "cerebras",
    "deepinfra",
    "mistral",
    "perplexity",
    "togetherai",
    "openrouter",
    "xai",
    "deepseek",
    "vercel",
    "fireworks-ai",
    "anthropic",
    "google",
    "azure",
    "cohere",
    "google-vertex",
    "amazon-bedrock",
  ]

  for (const id of supported) {
    test(`accepts gateway-supported provider "${id}"`, () => {
      expect(() => validateProviderConfig({ apiKey: "sk-123" }, id)).not.toThrow()
    })
  }

  test("rejects an unsupported providerId with a clear 400 message", () => {
    expect(issueText(() => validateProviderConfig({ apiKey: "sk-123" }, "aws-sagemaker"))).toMatch(
      /not supported by the gateway/i,
    )
  })

  for (const id of ["aws-sagemaker"]) {
    test(`rejects unroutable provider "${id}" (UI dropdown offers it, gateway does not register it)`, () => {
      expect(issueText(() => validateProviderConfig({ apiKey: "sk-123" }, id))).toMatch(/not supported by the gateway/i)
    })
  }

  test("rejects a SageMaker friendly name (substring match no longer routes)", () => {
    expect(
      issueText(() => validateProviderConfig({ region: "us-east-1", deploymentName: "e" }, "Amazon SageMaker")),
    ).toMatch(/not supported by the gateway/i)
  })

  test("rejects odd-case input the case-sensitive gateway would reject", () => {
    expect(issueText(() => validateProviderConfig({ apiKey: "sk-123" }, "OpenAI"))).toMatch(
      /not supported by the gateway/i,
    )
  })

  test("skips the gate when providerId is absent (nothing to validate)", () => {
    expect(() => validateProviderConfig({})).not.toThrow()
    expect(() => validateProviderConfig({ apiKey: "sk-123" })).not.toThrow()
  })
})

describe("assertSafeOutboundUrl — remote providers (default, fail-closed)", () => {
  test("accepts a public HTTPS provider endpoint", () => {
    expect(() => assertSafeOutboundUrl("https://api.openai.com/v1")).not.toThrow()
    expect(() => assertSafeOutboundUrl("https://api.cohere.com/v2")).not.toThrow()
  })

  test("rejects plain HTTP for remote providers", () => {
    expect(issueText(() => assertSafeOutboundUrl("http://api.openai.com/v1"))).toMatch(/internal|private|HTTPS/i)
  })

  test("rejects a private RFC1918 target (SSRF bypass)", () => {
    expect(issueText(() => assertSafeOutboundUrl("https://10.0.0.5/v1"))).toMatch(/internal|private/i)
    expect(issueText(() => assertSafeOutboundUrl("https://192.168.1.10/v1"))).toMatch(/internal|private/i)
    expect(issueText(() => assertSafeOutboundUrl("https://172.16.0.1/v1"))).toMatch(/internal|private/i)
  })

  test("rejects loopback and localhost", () => {
    expect(issueText(() => assertSafeOutboundUrl("https://127.0.0.1/v1"))).toMatch(/internal|private/i)
    expect(issueText(() => assertSafeOutboundUrl("https://localhost/v1"))).toMatch(/internal|private/i)
    expect(issueText(() => assertSafeOutboundUrl("https://[::1]/v1"))).toMatch(/internal|private/i)
  })

  test("rejects the cloud metadata endpoint (IMDS credential theft)", () => {
    expect(issueText(() => assertSafeOutboundUrl("https://169.254.169.254/latest/meta-data/"))).toMatch(
      /internal|private/i,
    )
    expect(issueText(() => assertSafeOutboundUrl("https://metadata.google.internal/"))).toMatch(/internal|private/i)
  })

  test("rejects IPv4-mapped-IPv6 evasion of the metadata host", () => {
    expect(issueText(() => assertSafeOutboundUrl("https://[::ffff:a9fe:a9fe]/"))).toMatch(/internal|private/i)
  })

  test("rejects a malformed URL", () => {
    expect(() => assertSafeOutboundUrl("not a url")).toThrow()
  })

  test("honours the operator env allowlist for a sanctioned on-prem HTTPS host", () => {
    process.env[ALLOWLIST] = "ollama.internal.corp"
    expect(() => assertSafeOutboundUrl("https://ollama.internal.corp:11434/v1")).not.toThrow()
  })
})

describe("assertSafeOutboundUrl — gateway-routed on-prem provider (operator allowlist)", () => {
  test("permits a private HTTP host for a non-local provider when allowlisted", () => {
    process.env[OUTBOUND] = "10.0.0.5"
    expect(() => assertSafeOutboundUrl("http://10.0.0.5:11434/v1")).not.toThrow()
    expect(() => assertSafeOutboundUrl("http://10.0.0.5:11434/v1", { authType: "api_key" })).not.toThrow()
  })

  test("still rejects a private HTTP host that is NOT allowlisted", () => {
    process.env[OUTBOUND] = "10.0.0.5"
    expect(issueText(() => assertSafeOutboundUrl("http://10.0.0.6:11434/v1"))).toMatch(/internal|private|HTTPS/i)
  })

  test("still rejects any private host when the allowlist is empty (fail-closed default)", () => {
    expect(issueText(() => assertSafeOutboundUrl("http://10.0.0.5:11434/v1"))).toMatch(/internal|private|HTTPS/i)
  })

  test("blocks a metadata IP even if the operator allowlists a different host", () => {
    process.env[OUTBOUND] = "10.0.0.5"
    expect(issueText(() => assertSafeOutboundUrl("http://169.254.169.254/latest/meta-data/"))).toMatch(
      /internal|private|HTTPS/i,
    )
  })
})

describe("assertSafeOutboundUrl — local on-prem runtimes (first-class)", () => {
  test("permits the default Ollama HTTP docker host", () => {
    expect(() => assertSafeOutboundUrl("http://host.docker.internal:11434", { authType: "local" })).not.toThrow()
  })

  test("permits an on-prem RFC1918 runtime over HTTP", () => {
    expect(() => assertSafeOutboundUrl("http://10.0.0.5:11434", { authType: "local" })).not.toThrow()
    expect(() => assertSafeOutboundUrl("http://192.168.1.50:8000/v1", { authType: "local" })).not.toThrow()
    expect(() => assertSafeOutboundUrl("http://127.0.0.1:11434", { authType: "local" })).not.toThrow()
  })

  test("still blocks the cloud metadata endpoint even in local mode", () => {
    expect(
      issueText(() => assertSafeOutboundUrl("http://169.254.169.254/latest/meta-data/", { authType: "local" })),
    ).toMatch(/metadata/i)
    expect(issueText(() => assertSafeOutboundUrl("http://metadata.google.internal/", { authType: "local" }))).toMatch(
      /metadata/i,
    )
    expect(issueText(() => assertSafeOutboundUrl("http://100.100.100.200/", { authType: "local" }))).toMatch(
      /metadata/i,
    )
  })

  test("blocks the metadata host via IPv4-mapped-IPv6 even in local mode", () => {
    expect(issueText(() => assertSafeOutboundUrl("http://[::ffff:a9fe:a9fe]/", { authType: "local" }))).toMatch(
      /metadata/i,
    )
  })

  test("rejects a non-http(s) scheme even in local mode", () => {
    expect(issueText(() => assertSafeOutboundUrl("file:///etc/passwd", { authType: "local" }))).toMatch(/http/i)
    expect(issueText(() => assertSafeOutboundUrl("gopher://10.0.0.1/", { authType: "local" }))).toMatch(/http/i)
  })

  test("operator allowlist can sanction a metadata host explicitly (escape hatch)", () => {
    process.env[OUTBOUND] = "metadata.google.internal"
    expect(() => assertSafeOutboundUrl("http://metadata.google.internal/", { authType: "local" })).not.toThrow()
  })
})

describe("validateProviderConfig — SSRF at config-write", () => {
  test("rejects a remote provider whose baseURL targets a private host", () => {
    expect(
      issueText(() => validateProviderConfig({ apiKey: "sk-1", baseURL: "https://169.254.169.254/v1" }, "openai")),
    ).toMatch(/internal|private|HTTPS/i)
  })

  test("rejects a remote provider whose baseUrl (lowercase) targets loopback", () => {
    expect(
      issueText(() => validateProviderConfig({ apiKey: "sk-1", baseUrl: "http://127.0.0.1:8080" }, "openai")),
    ).toMatch(/internal|private|HTTPS/i)
  })

  test("lets a remote provider reach loopback only when the operator names that host", () => {
    process.env[OUTBOUND] = "127.0.0.1"
    expect(() => validateProviderConfig({ apiKey: "sk-1", baseUrl: "http://127.0.0.1:8080" }, "openai")).not.toThrow()
    expect(
      issueText(() => validateProviderConfig({ apiKey: "sk-1", baseUrl: "http://localhost:8080" }, "openai")),
    ).toMatch(/internal|private|HTTPS/i)
  })

  test("accepts a public HTTPS remote provider baseURL", () => {
    expect(() =>
      validateProviderConfig({ apiKey: "sk-1", baseURL: "https://api.openai.com/v1" }, "openai"),
    ).not.toThrow()
  })

  test("accepts a local runtime on RFC1918 over HTTP with a bearer token", () => {
    expect(() =>
      validateProviderConfig(
        { authType: "local", apiKey: "tok-1", baseURL: "http://host.docker.internal:11434" },
        "openai-compatible",
      ),
    ).not.toThrow()
  })

  test("local runtime still requires a bearer token (existing policy preserved)", () => {
    expect(
      issueText(() =>
        validateProviderConfig({ authType: "local", baseURL: "http://10.0.0.5:11434" }, "openai-compatible"),
      ),
    ).toMatch(/authentication|bearer/i)
  })

  test("local runtime baseURL pointing at metadata is rejected even with a token", () => {
    expect(
      issueText(() =>
        validateProviderConfig(
          { authType: "local", apiKey: "tok-1", baseURL: "http://169.254.169.254/" },
          "openai-compatible",
        ),
      ),
    ).toMatch(/metadata/i)
  })
})

describe("validateProviderConfig — provider authentication methods", () => {
  test("rejects subscription OAuth such as Claude Pro/Max", () => {
    expect(issueText(() => validateProviderConfig({ authType: "oauth" }, "anthropic"))).toMatch(/not supported/i)
  })

  test("rejects an unknown authentication type", () => {
    expect(issueText(() => validateProviderConfig({ authType: "chatgpt-plus" }, "openai"))).toMatch(/not supported/i)
  })

  test("accepts an API key provider", () => {
    expect(() => validateProviderConfig({ authType: "api_key", apiKey: "sk-test" }, "anthropic")).not.toThrow()
    expect(() => validateProviderConfig({ apiKey: "sk-test" }, "anthropic")).not.toThrow()
  })

  test("rejects device-code sign-in and the retired GitHub provider ids", () => {
    expect(issueText(() => validateProviderConfig({ authType: "device_code" }, "openai"))).toMatch(/not supported/i)
    for (const retired of ["github", "github-copilot"]) {
      expect(issueText(() => validateProviderConfig({ apiKey: "sk-test" }, retired))).toMatch(/not supported/i)
    }
  })
})
