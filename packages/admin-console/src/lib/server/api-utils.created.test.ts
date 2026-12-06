import { describe, expect, it } from "bun:test"
import { createdLocation, createdResponse } from "./api-utils"

describe("createdResponse", () => {
  it("answers 201 with the item URL in Location and keeps the given headers", async () => {
    const request = new Request("https://console.example.test/api/v1/commands", { method: "POST" })
    const response = createdResponse(request, "cmd 1/2", { data: { id: "cmd 1/2" } }, { "Cache-Control": "no-store" })
    expect(response.status).toBe(201)
    expect(response.headers.get("location")).toBe("/api/v1/commands/cmd%201%2F2")
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({ data: { id: "cmd 1/2" } })
  })

  it("builds the item path from the collection path without its trailing slash or query", () => {
    const request = new Request("https://console.example.test/api/v1/web-search/threat-feeds/?x=1", { method: "POST" })
    expect(createdLocation(request, "f1")).toBe("/api/v1/web-search/threat-feeds/f1")
  })
})
