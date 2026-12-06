import { describe, expect, it } from "bun:test"
import { tomlCommentSpans } from "./toml-lexer"

function texts(source: string): string[] {
  return tomlCommentSpans(source).map((span) => span.text)
}

describe("tomlCommentSpans", () => {
  it("finds full-line and trailing comments", () => {
    expect(texts('# header\n[package]\nname = "x" # trailing\n')).toEqual(["# header", "# trailing"])
  })

  it("ignores hashes inside basic and literal strings and quoted keys", () => {
    const source = 'a = "#x"\nb = \'#y\'\nc = "esc \\" # z"\n"#key" = 1\n'
    expect(texts(source)).toEqual([])
  })

  it("ignores hashes inside multiline strings", () => {
    const source = 'a = """\n# body\n\\""" # still\n"""\nb = \'\'\'\n# raw\n\'\'\'\nc = """x"""" # real\n'
    expect(texts(source)).toEqual(["# real"])
  })

  it("does not let an unterminated single-line string swallow later lines", () => {
    expect(texts('a = "open\n# real\n')).toEqual(["# real"])
  })
})
