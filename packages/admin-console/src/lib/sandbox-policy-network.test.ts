import { describe, it, expect } from "bun:test"
import { effectiveNetworkStatus } from "./sandbox-policy-network"

describe("effectiveNetworkStatus", () => {
  it("is always open when the mode is off, regardless of the other fields", () => {
    expect(effectiveNetworkStatus({ mode: "off", allowNetwork: false, allowHosts: [] })).toBe("open")
    expect(effectiveNetworkStatus({ mode: "off", allowNetwork: true, allowHosts: ["x.example"] })).toBe("open")
  })

  it("is allow-listed whenever hosts are configured, in either workspace or strict mode", () => {
    expect(effectiveNetworkStatus({ mode: "workspace", allowNetwork: false, allowHosts: ["x.example"] })).toBe(
      "allow-listed",
    )
    expect(effectiveNetworkStatus({ mode: "strict", allowNetwork: true, allowHosts: ["x.example"] })).toBe(
      "allow-listed",
    )
  })

  it("respects the allowNetwork toggle in workspace mode with no allowed hosts", () => {
    expect(effectiveNetworkStatus({ mode: "workspace", allowNetwork: false, allowHosts: [] })).toBe("blocked")
    expect(effectiveNetworkStatus({ mode: "workspace", allowNetwork: true, allowHosts: [] })).toBe("open")
  })

  it("respects the allowNetwork toggle in strict mode with no allowed hosts", () => {
    expect(effectiveNetworkStatus({ mode: "strict", allowNetwork: false, allowHosts: [] })).toBe("blocked")
    expect(effectiveNetworkStatus({ mode: "strict", allowNetwork: true, allowHosts: [] })).toBe("open")
  })
})
