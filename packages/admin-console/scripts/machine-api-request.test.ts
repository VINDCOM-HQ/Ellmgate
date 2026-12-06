import { describe, expect, it } from "bun:test"
import type { IncomingMessage } from "node:http"
import { MACHINE_API_CONTENT_TYPE, labelBodylessMachineApiRequest } from "./machine-api-request.ts"

function request(method: string, url: string, headers: Record<string, string> = {}): IncomingMessage {
  return { method, url, headers: { ...headers } } as unknown as IncomingMessage
}

describe("labelBodylessMachineApiRequest", () => {
  it("labels a body-less API mutation from a client that sends no Origin, so Kit's form-CSRF check leaves it to the API's own auth", () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      for (const url of ["/api/v1/device/deregister", "/api/v1/agents/abc", "/api/v1/x?y=1", "/api/v1/x#frag"]) {
        const incoming = request(method, url, { authorization: "Bearer token" })
        labelBodylessMachineApiRequest(incoming)
        expect(incoming.headers["content-type"]).toBe(MACHINE_API_CONTENT_TYPE)
      }
    }
  })

  it("leaves every browser request alone, because browsers always send Origin on mutations", () => {
    const sameSite = request("POST", "/api/v1/getting-started/dismissal", { origin: "https://console.example" })
    const crossSite = request("DELETE", "/api/v1/agents/abc", { origin: "https://attacker.example" })
    const opaque = request("POST", "/api/v1/agents/abc", { origin: "null" })
    for (const incoming of [sameSite, crossSite, opaque]) {
      labelBodylessMachineApiRequest(incoming)
      expect(incoming.headers["content-type"]).toBeUndefined()
    }
  })

  it("never relabels a request that already declares a content type, so form posts stay subject to Kit's check", () => {
    const form = request("POST", "/api/v1/agents", { "content-type": "application/x-www-form-urlencoded" })
    labelBodylessMachineApiRequest(form)
    expect(form.headers["content-type"]).toBe("application/x-www-form-urlencoded")
  })

  it("leaves page routes, form actions, safe methods and look-alike paths alone", () => {
    for (const [method, url] of [
      ["POST", "/license?/activate"],
      ["POST", "/api"],
      ["POST", "/apiv1/x"],
      ["POST", "/%61pi/v1/x"],
      ["GET", "/api/v1/agents"],
      ["HEAD", "/api/v1/agents"],
      ["OPTIONS", "/api/v1/agents"],
    ] as const) {
      const incoming = request(method, url)
      labelBodylessMachineApiRequest(incoming)
      expect(incoming.headers["content-type"]).toBeUndefined()
    }
  })

  it("labels a body-less request with an explicit zero content length", () => {
    const zero = request("DELETE", "/api/v1/agents/abc", { authorization: "Bearer token", "content-length": "0" })
    labelBodylessMachineApiRequest(zero)
    expect(zero.headers["content-type"]).toBe(MACHINE_API_CONTENT_TYPE)
  })

  it("treats only Authorization as a machine credential, never a device header", () => {
    const device = request("POST", "/api/v1/device/heartbeats", { "x-ellmgate-device-id": "device-1" })
    labelBodylessMachineApiRequest(device)
    expect(device.headers["content-type"]).toBeUndefined()
  })

  it("leaves a request with a body but no content type unlabelled", () => {
    const withLength = request("POST", "/api/v1/agents", { authorization: "Bearer token", "content-length": "12" })
    const chunked = request("POST", "/api/v1/agents", { authorization: "Bearer token", "transfer-encoding": "chunked" })
    for (const incoming of [withLength, chunked]) {
      labelBodylessMachineApiRequest(incoming)
      expect(incoming.headers["content-type"]).toBeUndefined()
    }
  })

  it("leaves a request carrying a console session cookie unlabelled", () => {
    const incoming = request("POST", "/api/v1/agents/abc", {
      authorization: "Bearer token",
      cookie: "theme=dark; __session=opaque",
    })
    labelBodylessMachineApiRequest(incoming)
    expect(incoming.headers["content-type"]).toBeUndefined()
  })

  it("leaves a request with no machine credential unlabelled", () => {
    const anonymous = request("POST", "/api/v1/agents/abc")
    const cookieOnly = request("POST", "/api/v1/agents/abc", { cookie: "other=1" })
    for (const incoming of [anonymous, cookieOnly]) {
      labelBodylessMachineApiRequest(incoming)
      expect(incoming.headers["content-type"]).toBeUndefined()
    }
  })

  it("no longer labels the unrouted /mcp/ prefix or absolute-form look-alikes", () => {
    for (const url of ["/mcp/tools/call", "http://internal.invalid/license?/activate", "//api/v1/x"]) {
      const incoming = request("POST", url, { authorization: "Bearer token" })
      labelBodylessMachineApiRequest(incoming)
      expect(incoming.headers["content-type"]).toBeUndefined()
    }
  })

  it("never labels a protocol-relative or non-origin-form target that adapter-node would route differently", () => {
    for (const url of [
      "//evil/api/x",
      "//evil.example/api/v1/agents/abc",
      "///api/v1/x",
      "api/v1/x",
      "*",
      "",
      "\\evil/api/x",
      "/\\evil/api/x",
    ]) {
      const incoming = request("POST", url, { authorization: "Bearer token" })
      labelBodylessMachineApiRequest(incoming)
      expect(incoming.headers["content-type"]).toBeUndefined()
    }
  })

  it("leaves a request with no target unlabelled", () => {
    const incoming = { method: "POST", headers: { authorization: "Bearer token" } } as unknown as IncomingMessage
    labelBodylessMachineApiRequest(incoming)
    expect(incoming.headers["content-type"]).toBeUndefined()
  })
})
