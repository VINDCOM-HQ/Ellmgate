import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { MODELS_DEV_MAX_BYTES, ModelsDevFetchError, fetchModelsDevCatalogue } from "./models-dev-fetch"

const CATALOGUE = {
  openai: {
    id: "openai",
    name: "OpenAI",
    models: { "gpt-small": { id: "gpt-small", name: "GPT Small", limit: { context: 8192, output: 2048 } } },
  },
}

type Recorded = { url: string; method: string; headers: Headers }

let restore: (() => void) | null = null

afterEach(() => {
  restore?.()
  restore = null
})

function respondWith(respond: () => Response): Recorded[] {
  const calls: Recorded[] = []
  const spy = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    calls.push({ url: String(input), method: init?.method ?? "GET", headers: new Headers(init?.headers) })
    return respond()
  })
  restore = () => spy.mockRestore()
  return calls
}

describe("fetchModelsDevCatalogue", () => {
  test("sends Accept and no Content-Type or validator on a first fetch, and keeps the ETag", async () => {
    const calls = respondWith(() => Response.json(CATALOGUE, { headers: { ETag: '"cat-1"' } }))
    const result = await fetchModelsDevCatalogue(null)
    expect(result).toEqual({ kind: "updated", data: CATALOGUE, etag: '"cat-1"' })
    expect(calls[0]?.method).toBe("GET")
    expect(calls[0]?.headers.get("accept")).toBe("application/json")
    expect(calls[0]?.headers.get("content-type")).toBeNull()
    expect(calls[0]?.headers.get("if-none-match")).toBeNull()
  })

  test("sends the stored ETag in If-None-Match and reports 304 as unchanged", async () => {
    const calls = respondWith(() => new Response(null, { status: 304, headers: { ETag: '"cat-1"' } }))
    expect(await fetchModelsDevCatalogue('W/"cat-1"')).toEqual({ kind: "unchanged" })
    expect(calls[0]?.headers.get("if-none-match")).toBe('W/"cat-1"')
  })

  test("drops an ETag header that is not an entity tag", async () => {
    respondWith(() => Response.json(CATALOGUE, { headers: { ETag: "cat-1" } }))
    expect(await fetchModelsDevCatalogue(null)).toMatchObject({ kind: "updated", etag: null })
  })

  test("refuses a body over the size cap without parsing it", async () => {
    respondWith(
      () =>
        new Response("{}", {
          headers: { "Content-Type": "application/json", "Content-Length": String(MODELS_DEV_MAX_BYTES + 1) },
        }),
    )
    await expect(fetchModelsDevCatalogue(null)).rejects.toMatchObject({ reason: "too_large" })
  })

  test("refuses a streamed body that grows past the size cap", async () => {
    const chunk = new Uint8Array(1024 * 1024).fill(32)
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(chunk)
      },
    })
    respondWith(() => new Response(body))
    await expect(fetchModelsDevCatalogue(null)).rejects.toMatchObject({ reason: "too_large" })
  })

  test("refuses a non-2xx answer, a body that is not JSON and a document that is not a catalogue", async () => {
    respondWith(() => new Response("upstream text", { status: 503 }))
    await expect(fetchModelsDevCatalogue(null)).rejects.toMatchObject({ reason: "status", status: 503 })
    respondWith(() => new Response("not json"))
    await expect(fetchModelsDevCatalogue(null)).rejects.toMatchObject({ reason: "malformed" })
    respondWith(() => Response.json({ acme: { id: "acme" } }))
    await expect(fetchModelsDevCatalogue(null)).rejects.toBeInstanceOf(ModelsDevFetchError)
  })
})
