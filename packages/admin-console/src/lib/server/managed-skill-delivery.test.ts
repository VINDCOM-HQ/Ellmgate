import { beforeEach, describe, expect, mock, test } from "bun:test"

const warnings: Array<{ message: string; context: unknown }> = []

mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    warn: (message: string, context?: unknown) => warnings.push({ message, context }),
    error: () => undefined,
    info: () => undefined,
    debug: () => undefined,
  },
}))

const { deliverableSkills, resetDroppedSkillLog } = await import("./managed-skill-delivery")

const TENANT = "11110000-0000-4000-8000-000000000001"

function row(id: string, name: string, disabled = false, createdAt = new Date("2026-01-01T00:00:00.000Z")) {
  return { id, name, description: `${name} description`, content: `secret body of ${name}`, disabled, createdAt }
}

beforeEach(() => {
  warnings.length = 0
  resetDroppedSkillLog()
})

describe("deliverableSkills", () => {
  test("sends enabled skills with valid names in the agent shape", () => {
    expect(deliverableSkills([row("a", "code-review"), row("b", "other", true)], TENANT)).toEqual([
      { name: "code-review", description: "code-review description", content: "secret body of code-review" },
    ])
    expect(warnings).toEqual([])
  })

  test("drops a seeded CON row and other names the engine refuses", () => {
    const rows = [row("con", "CON"), row("nul", "nul"), row("com1", "Com1"), row("dots", ".."), row("ok", "ok")]
    expect(deliverableSkills(rows, TENANT).map((skill) => skill.name)).toEqual(["ok"])
  })

  test("logs each dropped row once with its id and reason only", () => {
    const rows = [row("con-id", "CON")]
    deliverableSkills(rows, TENANT)
    deliverableSkills(rows, TENANT)
    expect(warnings).toEqual([
      {
        message: "managed skill not delivered: name must be renamed",
        context: { tenantId: TENANT, skillId: "con-id", reason: "invalid_name" },
      },
    ])
    expect(JSON.stringify(warnings)).not.toContain("secret body")
    expect(JSON.stringify(warnings)).not.toContain("CON")
  })

  test("does not log a disabled row with an invalid name", () => {
    deliverableSkills([row("con-id", "CON", true)], TENANT)
    expect(warnings).toEqual([])
  })

  test("delivers exactly one of a seeded Foo/foo pair, the oldest, and withholds the other", () => {
    const rows = [
      row("newer", "foo", false, new Date("2026-02-01T00:00:00.000Z")),
      row("older", "Foo", false, new Date("2026-01-01T00:00:00.000Z")),
    ]
    expect(deliverableSkills(rows, TENANT).map((skill) => skill.name)).toEqual(["Foo"])
    expect(deliverableSkills([...rows].reverse(), TENANT).map((skill) => skill.name)).toEqual(["Foo"])
    expect(warnings).toEqual([
      {
        message: "managed skill not delivered: name must be renamed",
        context: { tenantId: TENANT, skillId: "newer", reason: "case_duplicate" },
      },
    ])
    expect(JSON.stringify(warnings)).not.toContain("foo")
  })

  test("breaks a created_at tie by id", () => {
    const at = new Date("2026-01-01T00:00:00.000Z")
    const rows = [row("b-id", "foo", false, at), row("a-id", "FOO", false, at)]
    expect(deliverableSkills(rows, TENANT).map((skill) => skill.name)).toEqual(["FOO"])
  })

  test("a disabled copy does not withhold the enabled one", () => {
    const rows = [row("older", "Foo", true, new Date("2026-01-01T00:00:00.000Z")), row("newer", "foo")]
    expect(deliverableSkills(rows, TENANT).map((skill) => skill.name)).toEqual(["foo"])
  })

  test("delivered names are unique case-insensitively", () => {
    const rows = [row("1", "Alpha"), row("2", "alpha"), row("3", "ALPHA"), row("4", "beta"), row("5", "Beta")]
    const names = deliverableSkills(rows, TENANT).map((skill) => skill.name.toLowerCase())
    expect(new Set(names).size).toBe(names.length)
    expect(names.sort()).toEqual(["alpha", "beta"])
  })
})
