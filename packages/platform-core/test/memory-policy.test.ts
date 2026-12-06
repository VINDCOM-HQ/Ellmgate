import { describe, expect, it } from "bun:test"
import { MemoryPolicy } from "../src/schemas/memory-policy"

describe("MemoryPolicy.DEFAULTS", () => {
  it("keeps workspace memory off", () => {
    expect(MemoryPolicy.DEFAULTS.enabled).toBe(false)
    expect(MemoryPolicy.Settings.parse(MemoryPolicy.DEFAULTS)).toEqual({
      enabled: false,
      retentionDays: 0,
      maxFactsPerWorkspace: 0,
      disallowedHalls: [],
      digestTokens: 200,
    })
  })
})

describe("MemoryPolicy.Update", () => {
  it("accepts every field within its bounds", () => {
    expect(
      MemoryPolicy.Update.parse({
        enabled: true,
        retentionDays: 3650,
        maxFactsPerWorkspace: 100000,
        disallowedHalls: ["personal"],
        digestTokens: 2000,
      }),
    ).toEqual({
      enabled: true,
      retentionDays: 3650,
      maxFactsPerWorkspace: 100000,
      disallowedHalls: ["personal"],
      digestTokens: 2000,
    })
  })

  it.each([
    ["a negative retention", { retentionDays: -1 }],
    ["a retention above ten years", { retentionDays: 3651 }],
    ["a fractional cap", { maxFactsPerWorkspace: 1.5 }],
    ["a cap above the maximum", { maxFactsPerWorkspace: 100001 }],
    ["a digest above 2000 tokens", { digestTokens: 2001 }],
    ["a string flag", { enabled: "true" }],
    ["an empty hall", { disallowedHalls: [" "] }],
    ["a hall that is too long", { disallowedHalls: ["h".repeat(65)] }],
    ["a hall with characters outside the hall alphabet", { disallowedHalls: ["../etc"] }],
    ["too many halls", { disallowedHalls: Array.from({ length: 65 }, (_, i) => `hall_${i}`) }],
    ["an unknown key", { tenantId: "11110000-0000-4000-8000-000000000001" }],
  ])("rejects %s", (_label, body) => {
    expect(MemoryPolicy.Update.safeParse(body).success).toBe(false)
  })

  it("normalises halls the way the engine does and removes duplicates", () => {
    expect(MemoryPolicy.Update.parse({ disallowedHalls: ["Personal Data", "personal_data", " Secrets "] })).toEqual({
      disallowedHalls: ["personal_data", "secrets"],
    })
  })
})

describe("MemoryPolicy.applyUpdate", () => {
  it("changes only the given fields", () => {
    const next = MemoryPolicy.applyUpdate(MemoryPolicy.DEFAULTS, { enabled: true, retentionDays: 30 })
    expect(next).toEqual({ ...MemoryPolicy.DEFAULTS, enabled: true, retentionDays: 30 })
  })
})

describe("MemoryPolicy.toManaged", () => {
  it("is the exact agent payload", () => {
    const managed = MemoryPolicy.toManaged({
      enabled: true,
      retentionDays: 7,
      maxFactsPerWorkspace: 10,
      disallowedHalls: ["personal"],
      digestTokens: 100,
    })
    expect(MemoryPolicy.Managed.parse(managed)).toEqual({
      enabled: true,
      retentionDays: 7,
      maxFactsPerWorkspace: 10,
      disallowedHalls: ["personal"],
      digestTokens: 100,
    })
  })
})

describe("MemoryPolicy.changedKeys", () => {
  it("lists the settings whose values differ", () => {
    expect(
      MemoryPolicy.changedKeys(MemoryPolicy.DEFAULTS, {
        ...MemoryPolicy.DEFAULTS,
        enabled: true,
        disallowedHalls: ["personal"],
      }),
    ).toEqual(["enabled", "disallowedHalls"])
  })
})

describe("MemoryPolicy.Import", () => {
  const full = {
    enabled: true,
    retentionDays: 1,
    maxFactsPerWorkspace: 2,
    disallowedHalls: ["Personal"],
    digestTokens: 3,
  }

  it("requires every setting and normalises halls", () => {
    expect(MemoryPolicy.Import.parse(full)).toEqual({ ...full, disallowedHalls: ["personal"] })
    expect(MemoryPolicy.Import.safeParse({ enabled: true }).success).toBe(false)
  })

  it("names the offending field for a bad hall", () => {
    const result = MemoryPolicy.Import.safeParse({ ...full, disallowedHalls: ["ok", "../etc"] })
    expect(result.success).toBe(false)
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toEqual(["disallowedHalls.1"])
  })

  it("refuses unknown keys", () => {
    expect(MemoryPolicy.Import.safeParse({ ...full, tenantId: "x" }).success).toBe(false)
  })
})
