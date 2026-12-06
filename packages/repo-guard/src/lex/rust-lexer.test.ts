import { describe, expect, it } from "bun:test"
import { lexRust, maskedRust } from "./rust-lexer"

function commentTexts(src: string): string[] {
  return lexRust(src).comments.map((span) => span.text)
}

describe("lexRust comments", () => {
  it("finds line, doc and inner doc comments", () => {
    const src = ["// plain", "/// outer doc", "//! inner doc", "fn main() {}"].join("\n")
    expect(commentTexts(src)).toEqual(["// plain", "/// outer doc", "//! inner doc"])
  })

  it("treats nested block comments as one comment", () => {
    const src = "fn a() {} /* outer /* inner */ still outer */ fn b() {}"
    expect(commentTexts(src)).toEqual(["/* outer /* inner */ still outer */"])
  })

  it("ignores comment markers inside ordinary strings", () => {
    expect(commentTexts('let url = "https://example.com/a//b"; let x = "/* no */";')).toEqual([])
  })

  it("ignores comment markers inside raw strings with hashes", () => {
    const src = 'let raw = r#"a "quoted" // not a comment"#; let more = r##"x "# /* y */ "##;'
    expect(commentTexts(src)).toEqual([])
  })

  it("handles byte, byte raw and C strings", () => {
    const src = 'let a = b"// x"; let b = br#"/* y */"#; let c = c"// z"; // real'
    expect(commentTexts(src)).toEqual(["// real"])
  })

  it("distinguishes char literals from lifetimes", () => {
    const src = [
      "fn f<'a>(s: &'a str) -> char {",
      "    let quote = '\"';",
      "    let slash = '/';",
      "    let escaped = '\\'';",
      "    let unicode = '\\u{1F600}';",
      "    'outer: loop { break 'outer; }",
      "    quote // trailing",
      "}",
    ].join("\n")
    expect(commentTexts(src)).toEqual(["// trailing"])
  })

  it("handles a double quote inside a char literal without opening a string", () => {
    expect(commentTexts("let q = '\"'; // after")).toEqual(["// after"])
  })

  it("handles byte char literals", () => {
    expect(commentTexts("let b = b'/'; let c = b'\\''; // x")).toEqual(["// x"])
  })

  it("does not treat identifiers ending in r or b as string prefixes", () => {
    expect(commentTexts('let bar = 1; let x = for_r"a"; // c')).toEqual(["// c"])
  })

  it("keeps scanning after an emoji char literal", () => {
    expect(commentTexts("let e = '😀'; // x")).toEqual(["// x"])
  })
})

describe("maskedRust", () => {
  it("blanks strings and comments but keeps newlines and code", () => {
    const src = 'let a = "x.unwrap()"; // .unwrap()\nlet b = c.unwrap();'
    const masked = maskedRust(src)
    expect(masked.split("\n")).toHaveLength(2)
    expect(masked.match(/unwrap/g)).toHaveLength(1)
    expect(masked).toContain("c.unwrap()")
  })
})
