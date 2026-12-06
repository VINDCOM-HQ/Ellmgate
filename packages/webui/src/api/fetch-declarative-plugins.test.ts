import { describe, expect, it, mock } from "bun:test"
import { fetchDeclarativePlugins } from "./fetch-declarative-plugins"

const ALPHA = "a0000000-0000-4000-8000-000000000001"
const BETA = "b0000000-0000-4000-8000-000000000002"
const ZULU = "c0000000-0000-4000-8000-000000000003"

function reply(body: unknown, status = 200, headers: Record<string, string> = {}): typeof fetch {
  return mock((_url: string) =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json", ...headers },
      }),
    ),
  ) as unknown as typeof fetch
}

describe("fetchDeclarativePlugins", () => {
  it("parses enabled plugins with the generated schema, drops disabled, trims and sorts", async () => {
    const fetchImpl = reply({
      data: [
        {
          id: ZULU,
          name: " Zulu ",
          enabled: true,
          description: "  last  ",
          tools: [
            { name: "zulu_do", description: "  does a thing  " },
            { name: "", description: "dropped" },
            { name: "zulu_more", description: "" },
          ],
        },
        { id: ALPHA, name: "Alpha", enabled: true, description: "first", tools: [] },
        { id: BETA, name: "Beta", enabled: false, description: null, tools: [] },
      ],
    })
    expect(await fetchDeclarativePlugins("https://gw.example.com/", fetchImpl)).toEqual([
      { id: ALPHA, name: "Alpha", description: "first", enabled: true, tools: [] },
      {
        id: ZULU,
        name: "Zulu",
        description: "last",
        enabled: true,
        tools: [{ name: "zulu_do", description: "does a thing" }, { name: "zulu_more" }],
      },
    ])
  })

  it("refuses a reply outside the gateway contract", async () => {
    const fetchImpl = reply({ data: [{ id: "not-a-uuid", name: "x", enabled: true, tools: [] }] })
    await expect(fetchDeclarativePlugins("https://gw.example.com", fetchImpl)).rejects.toThrow(
      "declarative-plugins failed: 200 invalid_response",
    )
  })

  it("lists no plugins when the gateway keeps them to enrolled devices", async () => {
    const fetchImpl = reply({}, 403, { "x-ellmgate-error-code": "enrolled_device_required" })
    expect(await fetchDeclarativePlugins("https://gw.example.com", fetchImpl)).toEqual([])
  })

  it("throws by status and error code, never with the reply text", async () => {
    const fetchImpl = reply(
      { error: { code: "service_unavailable", message: "secret upstream detail", status: 502 } },
      502,
    )
    const failure = await fetchDeclarativePlugins("https://gw.example.com", fetchImpl).catch((error: Error) => error)
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toBe("declarative-plugins failed: 502 service_unavailable")
    expect((failure as Error).message).not.toContain("secret")
  })
})
