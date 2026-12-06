import { describe, expect, it } from "bun:test"
import { domainHash, domainHashHex, hashToHex, hexToHash, isHashHex, sha256Hex } from "./hash"

describe("domain hashing", () => {
  it("uses the first eight bytes of SHA-256 read big-endian", () => {
    expect(sha256Hex("example.com")).toBe("a379a6f6eeafb9a55e378c118034e2751e682fab9f2d30ab13d2125586ce1947")
    expect(domainHashHex("example.com")).toBe("a379a6f6eeafb9a5")
    expect(domainHash("example.com")).toBe(0xa379a6f6eeafb9a5n)
  })

  it("matches the shared vectors used by the Rust crate", () => {
    expect(domainHashHex("xxx")).toBe("cd2eb0837c9b4c96")
    expect(domainHashHex("xn--bcher-kva.de")).toBe("dfb7cbaef73d9812")
  })

  it("round trips hex with zero padding", () => {
    expect(hashToHex(1n)).toBe("0000000000000001")
    expect(hexToHash("0000000000000001")).toBe(1n)
    expect(hexToHash(domainHashHex("example.org"))).toBe(domainHash("example.org"))
  })

  it("rejects malformed hex", () => {
    expect(isHashHex("A379A6F6EEAFB9A5")).toBe(false)
    expect(isHashHex("a379a6f6eeafb9a")).toBe(false)
    expect(() => hexToHash("zz79a6f6eeafb9a5")).toThrow()
  })
})
