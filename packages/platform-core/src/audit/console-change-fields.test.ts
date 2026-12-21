import { describe, expect, it } from "bun:test"
import { ConsoleChangeFields } from "./console-change-fields"
import { credentialUrl } from "../testing/credential-fixtures"

describe("ConsoleChangeFields.classify", () => {
  it("marks secrets, keys, tokens and sealed columns as secret", () => {
    const secret = [
      "apiKey",
      "clientSecret",
      "accessToken",
      "password",
      "providerConfig.apiKey",
      "webhookUrl",
      "tokenHash",
    ]
    expect(secret.map((field) => ConsoleChangeFields.classify("models", field))).toEqual(secret.map(() => "secret"))
  })

  it("marks personal data as personal, and a user's name only on user resources", () => {
    expect(ConsoleChangeFields.classify("users", "email")).toBe("personal")
    expect(ConsoleChangeFields.classify("users", "name")).toBe("personal")
    expect(ConsoleChangeFields.classify("roles", "name")).toBe("plain")
    expect(ConsoleChangeFields.classify("settings", "replyTo")).toBe("personal")
  })

  it("marks prompts, messages and free-text reasons as content", () => {
    expect(ConsoleChangeFields.classify("personas", "systemPrompt")).toBe("content")
    expect(ConsoleChangeFields.classify("verdicts", "reason")).toBe("content")
  })

  it("treats token counts, setting enums and feature switches as plain when listed, but never a bare token", () => {
    expect(ConsoleChangeFields.classify("token_limit", "maxTokens")).toBe("plain")
    expect(ConsoleChangeFields.classify("gateway-budget-policies", "tokenLimit")).toBe("plain")
    expect(ConsoleChangeFields.classify("memory-policy", "digestTokens")).toBe("plain")
    expect(ConsoleChangeFields.classify("security_config", "canaryTokensAction")).toBe("plain")
    expect(ConsoleChangeFields.classify("security_config", "secretScanning")).toBe("plain")
    expect(ConsoleChangeFields.classify("mcp-servers.tools.approval", "approvedDefinitionHash")).toBe("plain")
    expect(ConsoleChangeFields.classify("models", "modelOptions.reasoning")).toBe("plain")
    const secret = [
      "token",
      "tokens",
      "accessToken",
      "registrationToken",
      "webhookSecret",
      "tokenHash",
      "secretScanning.apiKey",
    ]
    expect(secret.filter((field) => ConsoleChangeFields.classify("security_config", field) !== "secret")).toEqual([])
  })

  it("keeps policy rule text restorable while secrets inside rules stay secret", () => {
    expect(ConsoleChangeFields.classify("policies", "rules.reason")).toBe("plain")
    expect(ConsoleChangeFields.classify("policies", "rules.keywords")).toBe("plain")
    expect(ConsoleChangeFields.classify("policies", "rules.apiKey")).toBe("secret")
    expect(ConsoleChangeFields.classify("verdicts", "rules.reason")).toBe("content")
  })

  it("masks every field a resource does not list as plain, and every field of an unknown resource", () => {
    expect(ConsoleChangeFields.classify("models", "enabled")).toBe("plain")
    expect(ConsoleChangeFields.classify("models", "pricing.input")).toBe("plain")
    expect(ConsoleChangeFields.classify("models", "baseUrl")).toBe("unlisted")
    expect(ConsoleChangeFields.classify("unknown_resource", "enabled")).toBe("unlisted")
    expect(ConsoleChangeFields.classify("constructor", "enabled")).toBe("unlisted")
    expect(ConsoleChangeFields.isMasked("roles", "name")).toBe(false)
    expect(ConsoleChangeFields.isMasked("roles", "notes")).toBe(true)
  })

  it("never lists an MCP server's or plugin's environment, arguments, command or request secrets as plain", () => {
    for (const field of ["env", "env.DATABASE_URL", "args", "command", "headers", "secrets", "tenantCredential"]) {
      expect(ConsoleChangeFields.isMasked("mcp-servers", field)).toBe(true)
    }
    for (const field of [
      "manifest.config",
      "manifest.auth",
      "manifest.tools.auth",
      "manifest.tools.request.headers",
      "manifest.tools.request.query",
      "manifest.tools.request.body",
      "manifest.tools.steps.request.headers",
      "secrets",
    ]) {
      expect(ConsoleChangeFields.isMasked("declarative-plugins", field)).toBe(true)
    }
    expect(ConsoleChangeFields.isMasked("declarative-plugins", "manifest.tools.request.url")).toBe(false)
  })
})

describe("ConsoleChangeFields.changedFields", () => {
  it("names changed top-level fields and ignores bookkeeping columns", () => {
    const before = { id: "a", enabled: true, retentionDays: 30, updatedAt: new Date(1) }
    const after = { id: "a", enabled: false, retentionDays: 30, updatedAt: new Date(2) }
    expect(ConsoleChangeFields.changedFields(before, after)).toEqual(["enabled"])
  })

  it("names sealed columns by their logical field", () => {
    expect(ConsoleChangeFields.changedFields({ providerConfigEnc: "x" }, { providerConfigEnc: "y" })).toEqual([
      "providerConfig",
    ])
  })

  it("descends into nested settings with identifier keys", () => {
    const before = { components: { gateway: "info", engine: "warn" } }
    const after = { components: { gateway: "debug", engine: "warn" } }
    expect(ConsoleChangeFields.changedFields(before, after)).toEqual(["components.gateway"])
  })

  it("never uses data-shaped keys such as emails as field names", () => {
    const before = { limits: { "ada@example.com": 1 } }
    const after = { limits: { "ada@example.com": 2 } }
    expect(ConsoleChangeFields.changedFields(before, after)).toEqual(["limits"])
  })

  it("lists every set field on create and delete", () => {
    expect(ConsoleChangeFields.changedFields(null, { enabled: true, label: "x", note: null })).toEqual([
      "enabled",
      "label",
    ])
    expect(ConsoleChangeFields.changedFields({ enabled: true }, null)).toEqual(["enabled"])
  })

  it("ignores key order inside values", () => {
    expect(ConsoleChangeFields.changedFields({ pricing: { a: 1, b: 2 } }, { pricing: { b: 2, a: 1 } })).toEqual([])
  })
})

describe("ConsoleChangeFields.changeDetail", () => {
  it("merges explicit fields, drops invalid names and lists masked fields", () => {
    const detail = ConsoleChangeFields.changeDetail("roles", {
      before: { name: "a" },
      after: { name: "b" },
      fields: ["tokenHash", "bad name", "x".repeat(300)],
    })
    expect(detail.fields).toEqual(["name", "tokenHash"])
    expect(detail.masked).toEqual(["tokenHash"])
  })

  it("lists an unlisted field as masked and a URL field whose secret parts were removed", () => {
    const detail = ConsoleChangeFields.changeDetail("mcp-servers", {
      before: { name: "a", url: "https://mcp.example.com/sse", env: {} },
      after: { name: "b", url: "https://ops:hunter2@mcp.example.com/sse?api_key=sk-live", env: { DATABASE_URL: "x" } },
    })
    expect(detail.fields).toEqual(["name", "url", "env"])
    expect(detail.masked).toEqual(["url", "env"])
  })

  it("does not list a partly listed field as masked when nothing inside it was hidden", () => {
    const manifest = (url: string) => ({ name: "weather", tools: [{ name: "now", request: { method: "GET", url } }] })
    const plain = ConsoleChangeFields.changeDetail("declarative-plugins", {
      before: { manifest: manifest("https://api.example.com/a") },
      after: { manifest: manifest("https://api.example.com/b") },
    })
    expect(plain.masked).toEqual([])
    const withHeaders = ConsoleChangeFields.changeDetail("declarative-plugins", {
      before: { manifest: manifest("https://api.example.com/a") },
      after: { manifest: { ...manifest("https://api.example.com/a"), config: { region: "eu" } } },
    })
    expect(withHeaders.masked).toEqual(["manifest.config"])
  })

  it("lists bot host field names by the bot host allowlist", () => {
    const detail = ConsoleChangeFields.changeDetail("bot_host", { fields: ["tier", "slack", "signing_key"] })
    expect(detail.masked).toEqual(["signing_key"])
  })
})

describe("ConsoleChangeFields.diff", () => {
  it("picks the raw values of the named keys and names the keys whose values differ", () => {
    const diff = ConsoleChangeFields.diff({ a: 1, b: { x: 1 }, c: 3 }, { a: 2, b: { x: 1 }, c: 3 }, ["a", "b", "d"])
    expect(diff).toEqual({ before: { a: 1, b: { x: 1 } }, after: { a: 2, b: { x: 1 } }, changed: ["a"] })
    expect(ConsoleChangeFields.diff(null, { a: 1 }, ["a"])).toEqual({ before: null, after: { a: 1 }, changed: ["a"] })
  })
})

describe("ConsoleChangeFields.snapshot", () => {
  it("keeps execution mappings out of saved credential history", () => {
    expect(ConsoleChangeFields.snapshot("integration-access-keys", {
      clientExecutionRules: [{ tool: "dispatch", path: "job.argv", operation: "program", value: "runner" }],
    }).values).toEqual({ clientExecutionRules: ConsoleChangeFields.MASKED })
  })
  it("masks tool names while retaining policy decisions", () => {
    expect(ConsoleChangeFields.snapshot("gateway-mcp-tool-allowlists", {
      capabilityNameNormalised: "confidential_tool", capabilityKind: "client_function", isAllowed: true,
    }).values).toEqual({
      capabilityNameNormalised: ConsoleChangeFields.MASKED, capabilityKind: "client_function", isAllowed: true,
    })
  })
  it("keeps listed plain values, masks secrets, personal data and unlisted fields, keeps booleans", () => {
    const snapshot = ConsoleChangeFields.snapshot("models", {
      enabled: true,
      modelId: "gpt-x",
      baseUrl: "https://models.example.com",
      ownerEmail: "ada@example.com",
      providerConfigEnc: "ciphertext",
      pricing: { apiKey: "sk-123", input: 3 },
      modelOptions: { reasoning: "high", streaming: false },
      retries: 3,
      archived: false,
    })
    expect(snapshot).toEqual({
      complete: true,
      values: {
        enabled: true,
        modelId: "gpt-x",
        baseUrl: ConsoleChangeFields.MASKED,
        ownerEmail: ConsoleChangeFields.MASKED,
        providerConfig: ConsoleChangeFields.MASKED,
        pricing: { apiKey: ConsoleChangeFields.MASKED, input: 3 },
        modelOptions: { reasoning: "high", streaming: false },
        retries: ConsoleChangeFields.MASKED,
        archived: false,
      },
    })
  })

  it("masks every value of a resource with no allowlist except booleans", () => {
    const snapshot = ConsoleChangeFields.snapshot("unlisted_settings", {
      mode: "strict",
      limit: 4,
      enabled: true,
      note: null,
    })
    expect(snapshot.values).toEqual({
      mode: ConsoleChangeFields.MASKED,
      limit: ConsoleChangeFields.MASKED,
      enabled: true,
      note: null,
    })
  })

  it("never records an MCP server's environment, arguments or command, even a database password", () => {
    const snapshot = ConsoleChangeFields.snapshot("mcp-servers", {
      name: "warehouse",
      type: "stdio",
      command: ["npx", "warehouse-mcp"],
      args: ["--token=ghp_live123", "--verbose"],
      env: {
        DATABASE_URL: credentialUrl({
          scheme: "postgres",
          user: "app",
          password: "s3cr3t",
          host: "db.internal",
          port: 5432,
          path: "/warehouse",
        }),
      },
      enabled: true,
    })
    expect(snapshot.values).toEqual({
      name: "warehouse",
      type: "stdio",
      command: ConsoleChangeFields.MASKED,
      args: ConsoleChangeFields.MASKED,
      env: ConsoleChangeFields.MASKED,
      enabled: true,
    })
    const text = JSON.stringify(snapshot.values)
    for (const secret of ["s3cr3t", "ghp_live123", "DATABASE_URL", "db.internal"]) expect(text).not.toContain(secret)
  })

  it("records a URL as its origin and path only, marking that parts were removed", () => {
    const snapshot = ConsoleChangeFields.snapshot("mcp-servers", {
      url: "https://ops:hunter2@mcp.example.com/v1/sse?api_key=sk-live-123#frag",
      resourceIndicator: "https://mcp.example.com/v1",
      description: "Mirror at https://mirror.example.com/x?token=abc and docs",
    })
    expect(snapshot.values).toEqual({
      url: `https://mcp.example.com/v1/sse${ConsoleChangeFields.MASKED}`,
      resourceIndicator: "https://mcp.example.com/v1",
      description: `Mirror at https://mirror.example.com/x${ConsoleChangeFields.MASKED} and docs`,
    })
    const text = JSON.stringify(snapshot.values)
    for (const secret of ["hunter2", "ops", "api_key", "sk-live-123", "frag", "token=abc"])
      expect(text).not.toContain(secret)
  })

  it("strips credentials from non-web URLs and masks a URL that does not parse", () => {
    const snapshot = ConsoleChangeFields.snapshot("network_proxy", {
      url: credentialUrl({
        scheme: "postgres",
        user: "app",
        password: "s3cr3t",
        host: "db.internal",
        port: 5432,
        path: "/warehouse?sslmode=require",
      }),
      bypass: ["http://[broken"],
    })
    expect(snapshot.values).toEqual({
      url: `postgres://db.internal:5432/warehouse${ConsoleChangeFields.MASKED}`,
      bypass: [ConsoleChangeFields.MASKED],
    })
  })

  it("keeps a declarative plugin's request shape but masks its auth, headers, query, body and config", () => {
    const snapshot = ConsoleChangeFields.snapshot("declarative-plugins", {
      name: "weather",
      manifest: {
        name: "weather",
        config: { region: "eu" },
        auth: { scheme: "api_key", name: "X-Key", value: "live-key", in: "header" },
        tools: [
          {
            name: "now",
            request: {
              method: "GET",
              url: "https://api.example.com/now?appid=abc",
              headers: { "X-Trace": "1" },
              query: { appid: "abc" },
              body: { secret: "x" },
            },
          },
        ],
      },
    })
    expect(snapshot.values).toEqual({
      name: "weather",
      manifest: {
        name: "weather",
        config: ConsoleChangeFields.MASKED,
        auth: ConsoleChangeFields.MASKED,
        tools: [
          {
            name: "now",
            request: {
              method: "GET",
              url: `https://api.example.com/now${ConsoleChangeFields.MASKED}`,
              headers: ConsoleChangeFields.MASKED,
              query: ConsoleChangeFields.MASKED,
              body: ConsoleChangeFields.MASKED,
            },
          },
        ],
      },
    })
  })

  it("marks an oversized snapshot incomplete instead of truncating it", () => {
    const snapshot = ConsoleChangeFields.snapshot("skills", {
      description: "x".repeat(ConsoleChangeFields.MAX_SNAPSHOT_BYTES),
    })
    expect(snapshot).toEqual({ values: null, complete: false })
  })
})
