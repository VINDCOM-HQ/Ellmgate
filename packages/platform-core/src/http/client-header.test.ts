import { describe, expect, it } from "bun:test"
import { PRODUCT_VERSION } from "@ellmgate-ai/sdk/contract"
import { HouseClient } from "./client-header"

describe("HouseClient.header", () => {
  it("names the component, its version, the API and the revision", () => {
    expect(HouseClient.header("webui", "1.4.0")).toBe("webui/1.4.0; api=1; rev=1")
    expect(HouseClient.header("console", "0.1.0-dev+3")).toBe("console/0.1.0-dev+3; api=1; rev=1")
  })

  it.each(["", "1.0; api=2", "1 0", "1.0\r\nx: y"])("refuses the version %j", (version) => {
    expect(() => HouseClient.header("webui", version)).toThrow()
  })

  it("names a component at the shipped product version", () => {
    expect(HouseClient.current("console")).toBe(`console/${PRODUCT_VERSION}; api=1; rev=1`)
    expect(HouseClient.current(HouseClient.ADMIN_CONSOLE)).toBe(HouseClient.current("console"))
  })

  it("refuses a component outside the published list", () => {
    expect(HouseClient.Component.safeParse("cli").success).toBe(false)
  })
})
