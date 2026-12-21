import { describe, expect, it } from "bun:test"
import z from "zod"
import { AgentHarness } from "./agent-harness"
import { ManagedConfigV2 } from "../config/managed-config-v2"

const FIXTURES = new URL("../../../engine-config-rs/fixtures/", import.meta.url)

const ParityCase = z.strictObject({ name: z.string(), harness: z.unknown(), accepted: z.boolean() })

const LINT = "bun run lint\n"
const LINT_DIGEST = "16cc5c3c5389b84c1fd1569074d2e9343d4c6f33eab38d863a3fd7899f554c4d"

const script = (content: string, name = "lint") => ({
  name,
  interpreter: "sh" as const,
  digest: AgentHarness.contentDigest(content),
  content,
})

async function readFixture(name: string): Promise<unknown> {
  return JSON.parse(await Bun.file(new URL(name, FIXTURES)).text())
}

async function validConfig(): Promise<Record<string, unknown>> {
  return z.record(z.string(), z.unknown()).parse(await readFixture("managed-config.v2.json"))
}

function withHarness(base: Record<string, unknown>, harness: unknown): Record<string, unknown> {
  const personas = z.array(z.record(z.string(), z.unknown())).parse(base.personas)
  return { ...base, personas: personas.map((persona, index) => (index === 0 ? { ...persona, harness } : persona)) }
}

describe("AgentHarness.contentDigest", () => {
  it("is the hex SHA-256 of the UTF-8 content", () => {
    expect(AgentHarness.contentDigest("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
    expect(AgentHarness.contentDigest("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    expect(AgentHarness.contentDigest(LINT)).toBe(LINT_DIGEST)
    expect(AgentHarness.contentDigest("é")).toBe("4a99557e4033c3539de2eb65472017cad5f9557f7a0625a09f1c3f6e2ba69c4c")
    expect(AgentHarness.contentDigest("\u{1F600}")).toBe("f0443a342c5ef54783a111b51ba56c938e474c32324d90c3a60c9c8e3a37e2d9")
  })

  it("lists the scripts whose digest does not match their content", () => {
    const harness = AgentHarness.Definition.parse({
      version: 1,
      checkScripts: [script(LINT), { ...script(LINT, "tamper"), content: "rm -rf /\n" }],
    })
    expect(AgentHarness.mismatchedDigests(harness)).toEqual([1])
    expect(AgentHarness.mismatchedDigests(AgentHarness.Definition.parse({ version: 1 }))).toEqual([])
  })
})

describe("AgentHarness.Definition", () => {
  it("fills the delegation, improvement and lessons defaults", () => {
    const parsed = AgentHarness.Definition.parse({ version: 1, delegation: {}, improvement: {}, lessons: {} })
    expect(parsed.delegation).toEqual({ mode: "write", requireScope: false })
    expect(parsed.improvement).toEqual({ mode: "off", candidates: 2 })
    expect(parsed.lessons).toEqual({ enabled: false, maxKept: 20 })
  })

  it("refuses unknown members at every level", () => {
    const cases: readonly unknown[] = [
      { version: 1, hooks: [] },
      { version: 1, delegation: { scope: [] } },
      { version: 1, checkScripts: [{ ...script(LINT), shell: "sh" }] },
      { version: 1, triggers: [{ event: "before_finish", action: { kind: "remind", text: "x" }, when: "always" }] },
      { version: 1, triggers: [{ event: "before_finish", action: { kind: "remind", text: "x", script: "lint" } }] },
      { version: 1, limits: { maxTokens: 1 } },
      { version: 1, improvement: { budget: 1 } },
      { version: 1, lessons: { shared: true } },
    ]
    for (const input of cases) expect(AgentHarness.Definition.safeParse(input).success).toBe(false)
  })

  it("lets a tool set name exact tools or a trailing wildcard segment, and guidance only exact tools", () => {
    for (const entry of ["read", "mcp:*", "mcp:github:*", "ext:*"]) {
      expect({ entry, ok: AgentHarness.ToolSetEntry.safeParse(entry).success }).toEqual({ entry, ok: true })
    }
    for (const entry of ["*", "**", "mcp*", "a:*:b", ":*", "mcp:**"]) {
      expect({ entry, ok: AgentHarness.ToolSetEntry.safeParse(entry).success }).toEqual({ entry, ok: false })
    }
    expect(AgentHarness.Definition.safeParse({ version: 1, toolGuidance: { "mcp:*": "Use it." } }).success).toBe(false)
  })

  it("holds tool guidance to 64 entries", () => {
    const guidance = (count: number) =>
      Object.fromEntries(Array.from({ length: count }, (_, index) => [`tool_${index}`, "Use it."]))
    expect(AgentHarness.TOOL_GUIDANCE_MAX).toBe(64)
    expect(AgentHarness.Definition.safeParse({ version: 1, toolGuidance: guidance(64) }).success).toBe(true)
    const over = AgentHarness.Definition.safeParse({ version: 1, toolGuidance: guidance(65) })
    expect(over.success).toBe(false)
    if (!over.success) expect(over.error.issues[0]?.path).toEqual(["toolGuidance"])
  })

  it("holds check script content to 65536 characters", () => {
    const content = "a".repeat(65_536)
    expect(AgentHarness.Definition.safeParse({ version: 1, checkScripts: [script(content)] }).success).toBe(true)
    const longer = `${content}a`
    expect(AgentHarness.Definition.safeParse({ version: 1, checkScripts: [script(longer)] }).success).toBe(false)
  })

  it("only accepts a version that is a safe positive integer", () => {
    expect(AgentHarness.Definition.safeParse({ version: Number.MAX_SAFE_INTEGER }).success).toBe(true)
    for (const version of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "1"]) {
      expect(AgentHarness.Definition.safeParse({ version }).success).toBe(false)
    }
  })
})

describe("AgentHarness.Availability", () => {
  const ID = "0b8f3f9e-61a4-4d0c-9a39-6f3a1c2b7d01"

  it("names apps from the managed config and people by id", () => {
    expect(AgentHarness.ClientApp).toBe(ManagedConfigV2.ClientApp)
    const parsed = AgentHarness.Availability.parse({ apps: ["desktop", "tui"], userIds: [ID], roleIds: [], departmentIds: [ID] })
    expect(parsed.apps).toEqual(["desktop", "tui"])
  })

  it("bounds the audience lists and the apps", () => {
    const ids = (count: number) => Array.from({ length: count }, () => ID)
    expect(AgentHarness.Availability.safeParse({ userIds: ids(AgentHarness.AUDIENCE_IDS_MAX) }).success).toBe(true)
    expect(AgentHarness.Availability.safeParse({ roleIds: ids(AgentHarness.AUDIENCE_IDS_MAX + 1) }).success).toBe(false)
    expect(AgentHarness.Availability.safeParse({ apps: ["tui", "tui", "tui", "tui", "tui", "tui"] }).success).toBe(false)
    expect(AgentHarness.Audience.safeParse({ apps: ["tui"] }).success).toBe(false)
  })

  it("refuses an unknown app, a non-uuid id and unknown members", () => {
    expect(AgentHarness.Availability.safeParse({ apps: ["browser"] }).success).toBe(false)
    expect(AgentHarness.Availability.safeParse({ userIds: ["alice"] }).success).toBe(false)
    expect(AgentHarness.Availability.safeParse({ groups: [ID] }).success).toBe(false)
  })
})

describe("AgentHarness parity with the engine", () => {
  it("accepts and refuses every shared harness case as the engine does", async () => {
    const base = await validConfig()
    const cases = z.array(ParityCase).parse(await readFixture("agent-harness.parity.json"))
    expect(cases.length).toBeGreaterThan(40)
    const misses = cases.flatMap((testCase) => {
      const result = ManagedConfigV2.parse(withHarness(base, testCase.harness))
      return result.success === testCase.accepted
        ? []
        : [`${testCase.name}: ${result.success ? "accepted" : JSON.stringify(result.issues)}`]
    })
    expect(misses).toEqual([])
  })
})

describe("AgentHarness.CUSTOM_PERSONAS_TARGET", () => {
  it("is the reserved target the shared parity case names", async () => {
    const cases = z.array(ParityCase).parse(await readFixture("agent-harness.parity.json"))
    const shared = cases.find((testCase) => testCase.name === "delegation to every delivered custom persona")
    const harness = AgentHarness.Definition.parse(shared?.harness)
    expect(shared?.accepted).toBe(true)
    expect(harness.delegation?.targets).toContain(AgentHarness.CUSTOM_PERSONAS_TARGET)
  })

  it("can never be a persona name", () => {
    expect(AgentHarness.AgentName.safeParse(AgentHarness.CUSTOM_PERSONAS_TARGET).success).toBe(false)
  })

  it("sits beside named targets in a delegation", () => {
    const delegation = { targets: ["explore", AgentHarness.CUSTOM_PERSONAS_TARGET] }
    expect(AgentHarness.Delegation.safeParse(delegation).success).toBe(true)
  })
})
