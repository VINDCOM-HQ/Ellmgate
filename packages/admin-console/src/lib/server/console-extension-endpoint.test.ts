import { describe, expect, it } from "bun:test"
import type {
  ConsoleExtensionEndpoint,
  ConsoleExtensionsModule,
} from "@vindcom/platform-core/enterprise-contracts/console-extensions"
import { ApiError } from "#lib/server/api-utils.ts"
import { serveExtensionEndpoint } from "./console-extension-endpoint.ts"

function module(endpoint: ConsoleExtensionEndpoint | null): ConsoleExtensionsModule {
  return {
    page: () => null,
    endpoint: () => endpoint,
    resolveSubjectIdentity: async () => ({ ok: false, reason: "unresolved" }),
    startupTasks: [],
  }
}

function event(path: string, method = "GET") {
  const url = new URL(path, "http://localhost")
  return { request: new Request(url.href, { method }), url }
}

describe("extension endpoint mount", () => {
  it("answers 404 when no extension is installed", async () => {
    expect((await serveExtensionEndpoint(event("/api/v1/anything"), async () => null)).status).toBe(404)
  })

  it("answers 404 when the installed extension does not claim the path", async () => {
    expect((await serveExtensionEndpoint(event("/api/v1/anything"), async () => module(null))).status).toBe(404)
  })

  it("answers 405 with Allow for a method the extension does not serve", async () => {
    const endpoint = { params: {}, handlers: { GET: async () => new Response("ok") } }
    const response = await serveExtensionEndpoint(event("/api/v1/x", "DELETE"), async () => module(endpoint))
    expect(response.status).toBe(405)
    expect(response.headers.get("allow")).toBe("GET")
  })

  it("passes the parsed parameters to the handler and answers HEAD from GET", async () => {
    const seen: Readonly<Record<string, string>>[] = []
    const endpoint = {
      params: { id: "7" },
      handlers: {
        GET: async (call: { params: Readonly<Record<string, string>> }) => {
          seen.push(call.params)
          return new Response("ok")
        },
      },
    }
    expect((await serveExtensionEndpoint(event("/api/v1/x/7"), async () => module(endpoint))).status).toBe(200)
    expect((await serveExtensionEndpoint(event("/api/v1/x/7", "HEAD"), async () => module(endpoint))).status).toBe(200)
    expect(seen).toEqual([{ id: "7" }, { id: "7" }])
  })

  it("turns a thrown error into the house error response", async () => {
    const endpoint = {
      params: {},
      handlers: {
        POST: async () => {
          throw new ApiError(403, "Forbidden", "forbidden")
        },
      },
    }
    const response = await serveExtensionEndpoint(event("/api/v1/x", "POST"), async () => module(endpoint))
    expect(response.status).toBe(403)
  })
})
