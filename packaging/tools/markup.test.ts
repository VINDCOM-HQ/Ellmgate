import { describe, expect, it } from "bun:test"
import { endTag, escapeMarkup, startTag, tagOpening, textElement } from "./markup"

describe("markup helpers", () => {
  it("writes start tags with their attributes in order and the requested ending", () => {
    expect(startTag("pkg-ref", { id: "ai.vindcom.ellmgate" }, "/>")).toBe('<pkg-ref id="ai.vindcom.ellmgate"/>')
    expect(startTag("PermissionEx", { Sddl: "D:P(A;;FA;;;SY)" }, " />")).toBe('<PermissionEx Sddl="D:P(A;;FA;;;SY)" />')
    expect(startTag("Component", { Id: "A", Win64: "yes" })).toBe('<Component Id="A" Win64="yes">')
    expect(startTag("releases")).toBe("<releases>")
    expect(endTag("releases")).toBe("</releases>")
    expect(tagOpening("Component", { Id: "A" })).toBe('<Component Id="A"')
  })

  it("escapes the characters that would end an attribute or open a tag", () => {
    expect(escapeMarkup('a & b < c > d "e"')).toBe("a &amp; b &lt; c &gt; d &quot;e&quot;")
    expect(startTag("url", { type: '"><x' })).toBe('<url type="&quot;&gt;&lt;x">')
    expect(textElement("name", {}, "<b>")).toBe("<name>&lt;b&gt;</name>")
  })

  it("writes a text element around its escaped text", () => {
    expect(textElement("icon", { type: "stock" }, "ai.vindcom.Ellmgate")).toBe(
      '<icon type="stock">ai.vindcom.Ellmgate</icon>',
    )
  })
})
