import { describe, expect, it } from "bun:test"
import {
  EngineRefusalError,
  clientHeader,
  engineHeaders,
  engineHeadersWithoutWorkspace,
  engineUrl,
  refusalMessage,
  workspaceHeaderValue,
} from "./engine-v1"
import { isUuidV7 } from "@ellmgate-ai/sdk/request-id"

const target = { baseUrl: "http://127.0.0.1:4096/", authHeader: "Basic abc", directory: "C:\\Users\\dev\\my repo" }

describe("engine v1 request helpers", () => {
  it("names this interface as vscode on API 1, revision 1", () => {
    expect(clientHeader()).toMatch(/^vscode\/[A-Za-z0-9.+-]+; api=1; rev=1$/)
  })

  it("builds /api/v1 urls with an optional query", () => {
    expect(engineUrl(target, "/sessions")).toBe("http://127.0.0.1:4096/api/v1/sessions")
    expect(engineUrl(target, "/sessions", { rootsOnly: "true" })).toBe(
      "http://127.0.0.1:4096/api/v1/sessions?rootsOnly=true",
    )
  })

  it("percent-encodes the workspace and lets no caller header override the handshake", () => {
    const headers = engineHeaders(target, { "x-ellmgate-client": "tui/9; api=1; rev=1", Accept: "application/json" })
    expect(headers["x-ellmgate-workspace"]).toBe(encodeURIComponent(target.directory))
    expect(headers["x-ellmgate-client"]).toBe(clientHeader())
    expect(headers.Authorization).toBe("Basic abc")
    expect(headers.Accept).toBe("application/json")
    expect(isUuidV7(headers["x-request-id"] ?? "")).toBe(true)
  })

  it("sends a fresh request id on every call", () => {
    expect(engineHeaders(target)["x-request-id"]).not.toBe(engineHeaders(target)["x-request-id"])
  })

  it("refuses an empty workspace and omits the workspace for engine-wide calls", () => {
    expect(() => workspaceHeaderValue("")).toThrow()
    const headers = engineHeadersWithoutWorkspace({ baseUrl: target.baseUrl, authHeader: undefined })
    expect(Object.keys(headers).sort()).toEqual(["x-ellmgate-client", "x-request-id"])
    expect(headers["x-ellmgate-client"]).toBe(clientHeader())
  })

  it("reads only the v1 error envelope whose status matches the reply", () => {
    const body = { error: { code: "not_found", message: "Not found", status: 404 } }
    expect(refusalMessage(404, body, "fallback")).toBe("Not found")
    expect(refusalMessage(500, body, "fallback")).toBe("fallback")
    expect(refusalMessage(404, { code: "not_found", error: "Not found" }, "fallback")).toBe("fallback")
    const error = EngineRefusalError.from(404, body, "fallback")
    expect(error.code).toBe("not_found")
    expect(error.message).toBe("Not found")
  })
})
