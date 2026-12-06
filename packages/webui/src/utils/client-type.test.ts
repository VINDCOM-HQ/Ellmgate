import { describe, expect, it } from "bun:test"
import { isUuidV7 } from "@vindcom/platform-core/http/request-id"
import { gatewayIdentityHeaders } from "./client-type"

describe("gatewayIdentityHeaders", () => {
  it("names the WebUI and gives every call a fresh UUIDv7 request id", () => {
    const first = gatewayIdentityHeaders()
    const second = gatewayIdentityHeaders()
    expect(first["x-ellmgate-client"]).toMatch(/^webui\/[A-Za-z0-9.+-]+; api=1; rev=1$/)
    expect(Object.keys(first).sort()).toEqual(["x-ellmgate-client", "x-request-id"])
    expect(isUuidV7(first["x-request-id"] ?? "")).toBe(true)
    expect(second["x-request-id"]).not.toBe(first["x-request-id"])
  })
})
