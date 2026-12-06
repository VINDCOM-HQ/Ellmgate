import { describe, expect, test } from "bun:test"
import { mapActivationServerStatus } from "./license-status-map"

describe("mapActivationServerStatus", () => {
  test("maps known statuses", () => {
    expect(mapActivationServerStatus("active")).toBe("active")
    expect(mapActivationServerStatus("grace_period")).toBe("grace_period")
    expect(mapActivationServerStatus("expired")).toBe("expired")
    expect(mapActivationServerStatus("suspended")).toBe("suspended")
    expect(mapActivationServerStatus("revoked")).toBe("suspended")
  })
})
