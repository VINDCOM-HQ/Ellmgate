import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "a1000000-0000-4000-8000-000000000001"
const FOREIGN = "f1000000-0000-4000-8000-000000000001"

type Row = { id: string; tenantId: string; name: string; type: string; priority: number }

const state = {
  rows: [] as Row[],
  executed: [] as string[],
  updates: [] as { id: string; priority: number }[],
  locked: false,
}

function stringsIn(value: unknown, seen: WeakSet<object> = new WeakSet()): string[] {
  if (typeof value === "string") return [value]
  if (typeof value !== "object" || value === null || seen.has(value)) return []
  seen.add(value)
  return Object.values(value).flatMap((entry) => stringsIn(entry, seen))
}

function tenantOf(condition: unknown): string | undefined {
  const found = stringsIn(condition)
  return [TENANT, FOREIGN].find((id) => found.includes(id))
}

function selector() {
  return {
    from: () => ({
      where: (condition: unknown) => {
        const rows = () => state.rows.filter((row) => row.tenantId === tenantOf(condition)).map((row) => ({ ...row }))
        return Object.assign(Promise.resolve(rows()), {
          for: async () => {
            state.locked = true
            return rows()
          },
        })
      },
    }),
  }
}

const executor = {
  select: selector,
  execute: async (query: { queryChunks?: { value?: string[] }[] }) => {
    state.executed.push((query.queryChunks ?? []).flatMap((chunk) => chunk.value ?? []).join(""))
    return []
  },
  update: () => ({
    set: (values: { priority: number }) => ({
      where: async (condition: unknown) => {
        const found = stringsIn(condition)
        const row = state.rows.find((candidate) => found.includes(candidate.id))
        if (row) state.updates.push({ id: row.id, priority: values.priority })
      },
    }),
  }),
}

mock.module("#db", () => ({
  db: () => ({ ...executor, transaction: async (run: (tx: typeof executor) => Promise<unknown>) => run(executor) }),
}))

const { assertPriorityFree, isPriorityConflict, priorityForCreate, reorderPolicies, withPriorityConflict } =
  await import("./policy-priority")

const row = (id: string, priority: number, type = "tool", tenantId = TENANT): Row => ({
  id,
  tenantId,
  name: id,
  type,
  priority,
})

async function rejection(run: () => Promise<unknown>): Promise<ApiError | undefined> {
  try {
    await run()
    return undefined
  } catch (error) {
    return error instanceof ApiError ? error : undefined
  }
}

describe("unique policy priority", () => {
  beforeEach(() => {
    state.rows = [
      row("p100", 100),
      row("p50", 50),
      row("p0", 0),
      row("filter", 7, "content_filter"),
      row("theirs", 3, "tool", FOREIGN),
    ]
    state.executed = []
    state.updates = []
    state.locked = false
  })

  it("gives a new policy the next free priority when none is chosen", async () => {
    expect(await priorityForCreate(TENANT, "tool", undefined)).toBe(101)
    expect(await priorityForCreate(TENANT, "content_filter", undefined)).toBe(0)
  })

  it("refuses a taken priority with 409 and a free suggestion, ignoring other tenants and unordered types", async () => {
    const taken = await rejection(() => priorityForCreate(TENANT, "file", 50))
    expect(taken?.status).toBe(409)
    expect(taken?.code).toBe("policy_priority_taken")
    expect(taken?.details).toEqual({ priority: 50, suggestedPriority: 51 })
    expect(await priorityForCreate(TENANT, "tool", 3)).toBe(3)
    expect(await priorityForCreate(TENANT, "tool", 7)).toBe(7)
    expect(await priorityForCreate(TENANT, "content_filter", 50)).toBe(50)
  })

  it("lets a policy keep its own priority and refuses another's", async () => {
    await assertPriorityFree(TENANT, "tool", 50, "p50")
    expect((await rejection(() => assertPriorityFree(TENANT, "tool", 0, "p50")))?.status).toBe(409)
  })

  it("turns a lost race on the database constraint into the same 409", async () => {
    const raced = Object.assign(new Error("conflict"), { code: "23P01", constraint_name: "policy_priority_unique" })
    expect(isPriorityConflict({ cause: raced })).toBe(true)
    expect(isPriorityConflict(Object.assign(new Error("x"), { code: "23505" }))).toBe(false)
    expect((await rejection(() => withPriorityConflict(4, async () => Promise.reject(raced))))?.status).toBe(409)
  })
})

describe("reordering policies", () => {
  beforeEach(() => {
    state.rows = [
      row("p100", 100),
      row("p50", 50),
      row("p0", 0),
      row("filter", 7, "content_filter"),
      row("theirs", 3, "tool", FOREIGN),
    ]
    state.executed = []
    state.updates = []
    state.locked = false
  })

  it("renumbers only the moved policies with the existing numbers, deferring the unique check, under a row lock", async () => {
    const result = await reorderPolicies(TENANT, ["p0", "p100", "p50"])
    expect(state.executed[0]).toContain('SET CONSTRAINTS "policy_priority_unique" DEFERRED')
    expect(state.locked).toBe(true)
    expect(result.before).toEqual(["p100", "p50", "p0"])
    expect(result.moved).toEqual([
      { id: "p0", from: 0, to: 100 },
      { id: "p100", from: 100, to: 50 },
      { id: "p50", from: 50, to: 0 },
    ])
    expect(state.updates).toEqual([
      { id: "p0", priority: 100 },
      { id: "p100", priority: 50 },
      { id: "p50", priority: 0 },
    ])
  })

  it("refuses a stale list: missing, extra, foreign or unordered policies", async () => {
    for (const order of [
      ["p100", "p50"],
      ["p100", "p50", "p0", "theirs"],
      ["p100", "p50", "theirs"],
      ["p100", "p50", "filter"],
    ]) {
      const stale = await rejection(() => reorderPolicies(TENANT, order))
      expect(stale?.status).toBe(409)
      expect(stale?.code).toBe("policy_order_stale")
    }
    expect(state.updates).toEqual([])
  })
})
