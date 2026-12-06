import { afterEach, describe, expect, it } from "bun:test"
import { cosine, trigrams } from "./embedding-vector"
import {
  AUXILIARY_MODEL_PREFIX,
  CONTROL_HEADER,
  EMBEDDING_DIMENSIONS,
  embeddingVector,
  Upstream,
  type JournalEntry,
} from "./server"

const TOKEN = "control-token-for-tests"
const running: Upstream[] = []

afterEach(() => {
  for (const upstream of running.splice(0)) upstream.stop()
})

function start(relay: Upstream | null = null): Upstream {
  const upstream = new Upstream({
    port: 0,
    controlToken: TOKEN,
    relay: relay === null ? null : { openai: `${relay.url}/openai`, anthropic: `${relay.url}/anthropic` },
  })
  upstream.start()
  running.push(upstream)
  return upstream
}

async function journal(upstream: Upstream): Promise<JournalEntry[]> {
  const response = await fetch(`${upstream.url}/__control/journal`, { headers: { [CONTROL_HEADER]: TOKEN } })
  return ((await response.json()) as { entries: JournalEntry[] }).entries
}

function embed(upstream: Upstream, body: unknown): Promise<Response> {
  return fetch(`${upstream.url}/openai/v1/embeddings`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer provider-key" },
    body: JSON.stringify(body),
  })
}

describe("fake embeddings", () => {
  it("answers one deterministic vector per input and journals the body", async () => {
    const upstream = start()
    const reply = (await (
      await embed(upstream, { model: "conformance-primary", input: ["alpha", "beta"] })
    ).json()) as {
      data: { index: number; embedding: number[] }[]
    }
    expect(reply.data.map((row) => row.index)).toEqual([0, 1])
    expect(reply.data[0]?.embedding).toHaveLength(EMBEDDING_DIMENSIONS)
    expect(reply.data[0]?.embedding).toEqual(embeddingVector("alpha"))
    expect(embeddingVector("alpha")).not.toEqual(embeddingVector("beta"))
    const single = (await (await embed(upstream, { model: "conformance-primary", input: "one" })).json()) as {
      data: unknown[]
    }
    expect(single.data).toHaveLength(1)
    const entries = await journal(upstream)
    expect(entries.map((entry) => [entry.path, entry.model, entry.auxiliary])).toEqual([
      ["/openai/v1/embeddings", "conformance-primary", false],
      ["/openai/v1/embeddings", "conformance-primary", false],
    ])
    expect(entries[0]?.body).toContain("alpha")
  })

  it("relays embeddings to the provider's embeddings path", async () => {
    const provider = start()
    const relay = start(provider)
    const reply = await embed(relay, { model: "conformance-primary", input: ["x"] })
    expect(reply.status).toBe(200)
    expect((await journal(provider)).map((entry) => entry.path)).toEqual(["/openai/v1/embeddings"])
  })
})

describe("fake embedding vectors", () => {
  it("have the 1536 dimensions of a text-embedding-3-small vector and unit length", () => {
    const vector = embeddingVector("Argo Rollouts is the approved progressive delivery tool")
    expect(EMBEDDING_DIMENSIONS).toBe(1536)
    expect(vector).toHaveLength(1536)
    expect(Math.abs(Math.sqrt(vector.reduce((total, value) => total + value * value, 0)) - 1)).toBeLessThan(1e-3)
    expect(embeddingVector("")).toHaveLength(1536)
  })

  it("put texts that share words and word parts near each other and unrelated texts far apart", () => {
    const section = embeddingVector(
      "Argo Rollouts is the approved progressive delivery tool for every conformance service.",
    )
    const near = embeddingVector("Which progressivedelivery toolchain is sanctioned for rollout?")
    const far = embeddingVector("Quarterly payroll exports reconcile against the ledger.")
    expect(cosine(section, near)).toBeGreaterThan(0.3)
    expect(cosine(section, far)).toBeLessThan(0.15)
    expect(cosine(section, near)).toBeGreaterThan(cosine(section, far) + 0.2)
  })

  it("splits text into padded lowercase character trigrams", () => {
    expect(trigrams("Ab, CD")).toEqual([" ab", "ab ", " cd", "cd "])
  })
})

describe("auxiliary embeddings", () => {
  it("journals a model under the auxiliary prefix as auxiliary so it never counts as a case request", async () => {
    const upstream = start()
    await embed(upstream, { model: `${AUXILIARY_MODEL_PREFIX}retrieval-embedding`, input: ["x"] })
    expect((await journal(upstream)).map((entry) => entry.auxiliary)).toEqual([true])
  })
})
