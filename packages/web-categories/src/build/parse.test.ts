import { describe, expect, it } from "bun:test"
import { parsePublicSuffixList } from "../psl"
import { parseSourceText } from "./parse"

const psl = parsePublicSuffixList(
  ["com", "com.au", "// ===BEGIN PRIVATE DOMAINS===", "blogspot.com", "*.hosting.example"].join("\n"),
)

describe("parseSourceText", () => {
  it("reads hosts files as exact hosts", () => {
    const result = parseSourceText(
      [
        "# comment",
        "0.0.0.0 One.Example.com",
        "127.0.0.1 www.two.example.com # trailing comment",
        "0.0.0.0 localhost",
        "192.168.1.1 redirect.example.com",
        "0.0.0.0 a.example.com b.example.com",
        "",
      ].join("\n"),
      "hosts",
      psl,
    )
    expect(result.domains).toEqual([
      { domain: "one.example.com", exact: true },
      { domain: "two.example.com", exact: true },
    ])
    expect(result.stats.nonBlockingAddress).toBe(1)
    expect(result.stats.invalid).toBe(1)
  })

  it("reads plain domain lists as whole-domain entries", () => {
    const result = parseSourceText("example.org\nbücher.de\n", "domains", psl)
    expect(result.domains).toEqual([
      { domain: "example.org", exact: false },
      { domain: "xn--bcher-kva.de", exact: false },
    ])
  })

  it("rejects IP addresses, invalid names, public suffixes and private-section parents", () => {
    const result = parseSourceText(
      [
        "10.0.0.1",
        "bad_name.example",
        "com.au",
        "blogspot.com",
        "hosting.example",
        "someone.blogspot.com",
        "x".repeat(3000),
      ].join("\n"),
      "domains",
      psl,
    )
    expect(result.domains).toEqual([{ domain: "someone.blogspot.com", exact: false }])
    expect(result.stats.invalid).toBe(3)
    expect(result.stats.publicSuffix).toBe(2)
    expect(result.stats.privateSectionParent).toBe(1)
  })

  it("never treats list content as anything but hostnames", () => {
    const result = parseSourceText(
      ["$(rm -rf /)", "<script>x</script>", "javascript:alert(1)", "../../etc/passwd", "a.example b.example"].join(
        "\n",
      ),
      "domains",
      psl,
    )
    expect(result.domains).toEqual([])
    expect(result.stats.invalid).toBe(5)
  })
})
