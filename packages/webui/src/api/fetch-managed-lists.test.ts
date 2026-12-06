import { describe, expect, it, mock } from "bun:test"
import { fetchManagedCommands } from "./fetch-managed-commands"
import { fetchManagedSkills } from "./fetch-managed-skills"

const FIRST = "a0000000-0000-4000-8000-000000000001"
const SECOND = "b0000000-0000-4000-8000-000000000002"

function reply(body: unknown, status = 200): typeof fetch {
  return mock((_url: string) =>
    Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })),
  ) as unknown as typeof fetch
}

describe("fetchManagedCommands", () => {
  it("parses the generated command schema, trims names and sorts", async () => {
    const fetchImpl = reply({
      data: [
        { id: SECOND, name: " zeta ", template: "z", description: null, agent: null, model: null },
        { id: FIRST, name: "alpha", template: "a", description: "d", agent: "build", model: "m" },
      ],
    })
    expect(await fetchManagedCommands("https://gw.example.com/", fetchImpl)).toEqual([
      { id: FIRST, name: "alpha", template: "a", description: "d", agent: "build", model: "m" },
      { id: SECOND, name: "zeta", template: "z", description: null, agent: null, model: null },
    ])
  })

  it("refuses a row with an unknown field", async () => {
    const fetchImpl = reply({
      data: [{ id: FIRST, name: "a", template: "a", description: null, agent: null, model: null, extra: 1 }],
    })
    await expect(fetchManagedCommands("https://gw.example.com", fetchImpl)).rejects.toThrow(
      "commands failed: 200 invalid_response",
    )
  })

  it("throws by status without the reply text", async () => {
    const failure = await fetchManagedCommands("https://gw.example.com", reply("upstream secret", 500)).catch(
      (error: Error) => error,
    )
    expect((failure as Error).message).toBe("commands failed: 500")
  })
})

describe("fetchManagedSkills", () => {
  it("drops disabled skills and keeps a trimmed description only when present", async () => {
    const fetchImpl = reply({
      data: [
        { name: "write", description: "  Writes  ", disabled: false },
        { name: "hidden", description: null, disabled: true },
        { name: "audit", description: null, disabled: false },
      ],
    })
    expect(await fetchManagedSkills("https://gw.example.com", fetchImpl)).toEqual([
      { name: "audit" },
      { name: "write", description: "Writes" },
    ])
  })

  it("throws by status and code", async () => {
    const fetchImpl = reply({ error: { code: "unauthorized", message: "no", status: 401 } }, 401)
    await expect(fetchManagedSkills("https://gw.example.com", fetchImpl)).rejects.toThrow(
      "skills failed: 401 unauthorized",
    )
  })
})
