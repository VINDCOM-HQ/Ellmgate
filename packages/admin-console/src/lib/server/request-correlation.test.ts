import { describe, expect, it } from "bun:test"
import { runWithLogContext } from "@ellmgate-ai/util/structured-logger"
import { isUuidV7, uuidV7 } from "@vindcom/platform-core/http/request-id"
import { currentRequestId, houseHeaders } from "./request-correlation"

describe("houseHeaders", () => {
  it("names the console and passes on the request id of the call being served", () => {
    const id = uuidV7()
    const headers = runWithLogContext({ requestId: id }, () => houseHeaders())
    expect(headers["x-request-id"]).toBe(id)
    expect(headers["x-ellmgate-client"]).toMatch(/^console\/[A-Za-z0-9.+-]+; api=1; rev=1$/)
  })

  it("originates a fresh UUIDv7 outside a request", () => {
    expect(currentRequestId()).toBeUndefined()
    const first = houseHeaders()["x-request-id"] ?? ""
    const second = houseHeaders()["x-request-id"] ?? ""
    expect(isUuidV7(first)).toBe(true)
    expect(second).not.toBe(first)
  })
})
