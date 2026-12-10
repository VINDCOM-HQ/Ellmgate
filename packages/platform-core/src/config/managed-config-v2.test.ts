import { describe, expect, it } from "bun:test"
import z from "zod"
import { ManagedConfigV2 } from "./managed-config-v2"

const FIXTURES = new URL("../../../engine-config-rs/fixtures/", import.meta.url)

const InvalidCase = z.strictObject({
  name: z.string(),
  set: z.record(z.string(), z.unknown()).optional(),
  remove: z.array(z.string()).optional(),
  replace: z.unknown().optional(),
  code: ManagedConfigV2.IssueCode,
  path: z.string().nullable(),
})
type InvalidCase = z.infer<typeof InvalidCase>

async function readFixture(name: string): Promise<unknown> {
  return JSON.parse(await Bun.file(new URL(name, FIXTURES)).text())
}

async function validConfig(): Promise<Record<string, unknown>> {
  return z.record(z.string(), z.unknown()).parse(await readFixture("managed-config.v2.json"))
}

function bodyFor(testCase: InvalidCase, base: Record<string, unknown>): unknown {
  if ("replace" in testCase) return testCase.replace
  const removed = new Set([...(testCase.remove ?? []), ...Object.keys(testCase.set ?? {})])
  return {
    ...Object.fromEntries(Object.entries(base).filter(([key]) => !removed.has(key))),
    ...testCase.set,
  }
}

const AWAITING_ENGINE_SCHEMA: readonly string[] = []

function without(base: Record<string, unknown>, key: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(base).filter(([name]) => name !== key))
}

describe("ManagedConfigV2", () => {
  it("parses the shared fixture", async () => {
    const result = ManagedConfigV2.parse(await validConfig())
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.formatVersion).toBe(2)
    expect(result.data.personas).toHaveLength(3)
    expect(result.data.toolPermissions).toHaveLength(7)
    expect(Object.keys(result.data.extensions)).toEqual(["exampleExtension"])
  })

  it("types every managed section", async () => {
    const result = ManagedConfigV2.parse(await validConfig())
    if (!result.success) throw new Error("fixture must parse")
    const config = result.data
    expect(config.memory?.compactionThresholdPercent).toBe(80)
    expect(config.webSearch?.mode).toBe("blocklist")
    expect(config.usageLimits[0]?.limitType).toBe("tokens")
    expect(config.security?.customPatterns[0]?.action).toBe("audit")
    expect(config.sandbox?.entries[0]?.spec.mode).toBe("workspace")
    expect(config.advisor?.checkCategories).toEqual(["hallucinations", "security_risks"])
    expect(config.sessionExports?.adminContentAccess).toBe("full")
    expect(config.declarativePlugins[0]?.manifest.tools).toHaveLength(2)
    expect(config.approvedModels.map((model) => model.reasoning)).toEqual([true, false])
  })

  it("accepts the engine contract the schema allows and asks for an update above it", async () => {
    const base = await validConfig()
    const schema = z
      .object({ properties: z.object({ requiredEngineContract: z.object({ maximum: z.number() }) }) })
      .parse(JSON.parse(await Bun.file(new URL("../config.v2.schema.json", FIXTURES)).text()))
    expect(schema.properties.requiredEngineContract.maximum).toBe(ManagedConfigV2.ENGINE_CONTRACT)
    expect(ManagedConfigV2.parse({ ...base, requiredEngineContract: ManagedConfigV2.ENGINE_CONTRACT }).success).toBe(true)
    const newer = ManagedConfigV2.parse({ ...base, requiredEngineContract: ManagedConfigV2.ENGINE_CONTRACT + 1, extra: 1 })
    expect(newer.success).toBe(false)
    if (newer.success) return
    expect(newer.issues).toEqual([
      expect.objectContaining({ code: "engine_update_required", path: "/requiredEngineContract" }),
    ])
  })

  it("keeps the shared fixture unchanged", async () => {
    const base = await validConfig()
    const result = ManagedConfigV2.parse(base)
    const written: unknown = result.success ? result.data : undefined
    expect(written).toEqual(base)
  })

  it("rejects every shared invalid case with the same code and path as the engine", async () => {
    const base = await validConfig()
    const cases = z.array(InvalidCase).parse(await readFixture("managed-config.v2.invalid.json"))
    expect(cases.length).toBeGreaterThan(20)
    const misses = cases.flatMap((testCase) => {
      const result = ManagedConfigV2.parse(bodyFor(testCase, base))
      if (result.success) return [`${testCase.name}: accepted`]
      const matched = result.issues.some(
        (found) => found.code === testCase.code && (testCase.path === null || found.path === testCase.path),
      )
      return matched ? [] : [`${testCase.name}: ${JSON.stringify(result.issues)}`]
    })
    expect(misses).toEqual([])
  })

  it("parses the shared bootstrap fixture with the same config", async () => {
    const result = ManagedConfigV2.parseBootstrap(await readFixture("bootstrap.v2.json"))
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.config).toEqual(ManagedConfigV2.Body.parse(await validConfig()))
    expect(result.data.user.roles).toHaveLength(1)
  })

  it("refuses a bootstrap body whose config has another format version", async () => {
    const bootstrap = z.record(z.string(), z.unknown()).parse(await readFixture("bootstrap.v2.json"))
    const config = { ...(await validConfig()), formatVersion: 1 }
    const result = ManagedConfigV2.parseBootstrap({ ...bootstrap, config })
    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.issues[0]).toMatchObject({ code: "config_format_unsupported", path: "/config/formatVersion" })
  })

  it("refuses a bootstrap body without config", () => {
    const result = ManagedConfigV2.parseBootstrap({ tenant: {}, user: {} })
    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.issues[0]).toMatchObject({ code: "not_an_object", path: "/config" })
  })

  it("lets ask take a session answer and ask every time never", () => {
    expect(ManagedConfigV2.acceptsSessionReply("ask")).toBe(true)
    expect(ManagedConfigV2.acceptsSessionReply("ask_allow_session")).toBe(true)
    expect(ManagedConfigV2.acceptsSessionReply("ask_every_time")).toBe(false)
    expect(ManagedConfigV2.acceptsSessionReply("deny")).toBe(false)
    expect(ManagedConfigV2.PermissionAction.safeParse("ask_every_time").success).toBe(true)
    expect(ManagedConfigV2.PermissionAction.safeParse("always").success).toBe(false)
  })

  it("resolves the default agent per client with the fallback", async () => {
    const result = ManagedConfigV2.parse(await validConfig())
    if (!result.success) throw new Error("fixture must parse")
    const defaults = result.data.defaultAgents
    expect(ManagedConfigV2.defaultAgentFor(defaults, "desktop")).toBe("reviewer")
    expect(ManagedConfigV2.defaultAgentFor(defaults, "webui")).toBe("build")
    expect(ManagedConfigV2.defaultAgentFor(defaults, "bots")).toBe("helper")
  })

  it("requires the same top-level keys as the engine schema", async () => {
    const base = await validConfig()
    const schema = z
      .object({ required: z.array(z.string()), properties: z.record(z.string(), z.unknown()) })
      .parse(JSON.parse(await Bun.file(new URL("../config.v2.schema.json", FIXTURES)).text()))
    expect(AWAITING_ENGINE_SCHEMA.filter((key) => Object.hasOwn(schema.properties, key))).toEqual([])
    expect([...Object.keys(schema.properties), ...AWAITING_ENGINE_SCHEMA].sort()).toEqual(
      Object.keys(ManagedConfigV2.Body.shape).sort(),
    )
    const required = new Set(schema.required)
    const mismatched = Object.keys(schema.properties).filter(
      (key) => ManagedConfigV2.parse(without(base, key)).success === required.has(key),
    )
    expect(mismatched).toEqual([])
  })

  it("keeps retired keys out of the body", () => {
    const keys = new Set(Object.keys(ManagedConfigV2.Body.shape))
    expect(ManagedConfigV2.RETIRED_KEYS.filter((key) => keys.has(key))).toEqual([])
  })
})

describe("ManagedConfigV2 rule identity", () => {
  const rule = { permission: "bash", pattern: "*", action: "ask" } as const

  it("carries the console's rule id on every delivered rule", async () => {
    const result = ManagedConfigV2.parse(await validConfig())
    if (!result.success) throw new Error("fixture must parse")
    const ids = result.data.toolPermissions.map((entry) => entry.ruleId)
    expect(ids.every((id) => ManagedConfigV2.RuleId.safeParse(id).success)).toBe(true)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it("requires a rule id on organisation rules and leaves persona rules without one", async () => {
    const base = await validConfig()
    const missing = ManagedConfigV2.parse({ ...base, toolPermissions: [rule] })
    expect(missing.success).toBe(false)
    if (!missing.success) expect(missing.issues[0]).toMatchObject({ code: "invalid_shape", path: "/toolPermissions/0/ruleId" })
    expect(ManagedConfigV2.Persona.shape.permissions.element.safeParse(rule).success).toBe(true)
  })

  it("accepts opaque ids and refuses ones a key could not carry", () => {
    for (const ruleId of ["019b0a52-7c00-7a3e-9d41-5b2f8c6e1a01", "a", "policy:1.rule_2-x", "r".repeat(128)]) {
      expect({ ruleId, ok: ManagedConfigV2.ToolPermissionRule.safeParse({ ...rule, ruleId }).success }).toEqual({ ruleId, ok: true })
    }
    for (const ruleId of ["", " a", "a b", "-a", "r".repeat(129), "a/b", "a\u0000b"]) {
      expect({ ruleId, ok: ManagedConfigV2.ToolPermissionRule.safeParse({ ...rule, ruleId }).success }).toEqual({ ruleId, ok: false })
    }
  })

  it("refuses the same rule id twice", async () => {
    const base = await validConfig()
    const ruleId = "019b0a52-7c00-7a3e-9d41-5b2f8c6e1a01"
    const result = ManagedConfigV2.parse({ ...base, toolPermissions: [{ ...rule, ruleId }, { ...rule, action: "deny", ruleId }] })
    expect(result.success).toBe(false)
    if (!result.success) expect(result.issues).toEqual([expect.objectContaining({ code: "duplicate_name", path: "/toolPermissions/1/ruleId" })])
  })
})

describe("ManagedConfigV2 approved model limit", () => {
  const base = { providerId: "openai", modelId: "gpt-small", reasoning: false }

  it("keeps a delivered context limit", () => {
    const limit = { context: 8192, output: 2048, input: 6000 }
    expect(ManagedConfigV2.ApprovedModel.parse({ ...base, limit }).limit).toEqual(limit)
  })

  it("accepts a model with no limit", () => {
    expect(ManagedConfigV2.ApprovedModel.parse(base).limit).toBeUndefined()
  })

  it("rejects provider options, which the gateway applies", () => {
    expect(ManagedConfigV2.ApprovedModel.safeParse({ ...base, providerConfig: {} }).success).toBe(false)
    expect(ManagedConfigV2.ApprovedModel.safeParse({ ...base, modelOptions: {} }).success).toBe(false)
  })

  it("rejects a malformed limit", () => {
    expect(ManagedConfigV2.ApprovedModel.safeParse({ ...base, limit: { context: 8192 } }).success).toBe(false)
    expect(ManagedConfigV2.ApprovedModel.safeParse({ ...base, limit: { context: -1, output: 1 } }).success).toBe(false)
  })
})

describe("ManagedConfigV2 licence block", () => {
  it("carries the licence block as a closed code", async () => {
    const base = await validConfig()
    for (const code of ["license_not_activated", "license_expired", "license_suspended", "license_revoked"]) {
      expect(ManagedConfigV2.parse({ ...base, licenseBlockedReason: code }).success).toBe(true)
    }
  })

  it("refuses free text and the retired flag", async () => {
    const base = await validConfig()
    expect(ManagedConfigV2.parse({ ...base, licenseBlockedReason: "Not activated." }).success).toBe(false)
    expect(ManagedConfigV2.parse({ ...base, licenseBlocked: true }).success).toBe(false)
  })
})

describe("ManagedConfigV2 extension sections", () => {
  it("accepts and keeps any named extension section object", async () => {
    const base = await validConfig()
    for (const key of ["exampleExtension", "a", "anotherSection2"]) {
      const body = { ...base, extensions: { [key]: { enabled: true } } }
      const result = ManagedConfigV2.parse(body)
      expect({ key, success: result.success }).toEqual({ key, success: true })
      if (result.success) expect(result.data.extensions[key]).toEqual({ enabled: true })
    }
  })

  it("refuses an extension section with a bad name or a body that is not an object", async () => {
    const base = await validConfig()
    const cases: readonly (readonly [string, unknown])[] = [
      ["Example", {}],
      ["example-extension", {}],
      ["1example", {}],
      [`a${"b".repeat(64)}`, {}],
      ["exampleExtension", true],
      ["exampleExtension", ["enabled"]],
    ]
    for (const [key, section] of cases) {
      const result = ManagedConfigV2.parse({ ...base, extensions: { [key]: section } })
      expect({ key, success: result.success }).toEqual({ key, success: false })
      if (!result.success) expect(result.issues[0]?.code).toBe("invalid_shape")
    }
  })
})

describe("ManagedConfigV2 logging", () => {
  it("accepts a config without logging, as the console sends when nothing is configured", async () => {
    const base = without(await validConfig(), "logging")
    expect(Object.hasOwn(base, "logging")).toBe(false)
    expect(ManagedConfigV2.parse(base).success).toBe(true)
  })

  it("reads the shared fixture's logging block, debug end included", async () => {
    const result = ManagedConfigV2.parse(await validConfig())
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.logging).toEqual({
        level: "info",
        components: { engine: "debug", netproxy: "warn" },
        debugUntil: "2030-01-01T00:00:00.000Z",
      })
    }
  })

  it("accepts the default level with engine-side component levels", async () => {
    const logging = { level: "warn", components: { engine: "debug", tui: "info", netproxy: "error" } } as const
    const result = ManagedConfigV2.parse({ ...(await validConfig()), logging })
    expect(result.success).toBe(true)
    if (result.success) expect(result.data.logging).toEqual(logging)
  })

  it("refuses trace, a gateway or WebUI component and unknown members", async () => {
    const base = await validConfig()
    const cases = [
      { level: "trace" },
      { level: "info", components: { gateway: "debug" } },
      { level: "info", components: { webui: "debug" } },
      { level: "info", components: { engine: "trace" } },
      { level: "info", format: "json" },
      { components: { engine: "debug" } },
    ]
    for (const logging of cases) {
      const result = ManagedConfigV2.parse({ ...base, logging })
      expect(result.success).toBe(false)
      if (!result.success) expect(result.issues[0]).toMatchObject({ code: "invalid_shape" })
      if (!result.success) expect(result.issues[0]?.path.startsWith("/logging")).toBe(true)
    }
  })
})
