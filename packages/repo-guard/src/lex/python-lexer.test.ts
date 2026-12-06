import { describe, expect, it } from "bun:test"
import { pythonCommentSpans } from "./python-lexer"

function texts(source: string): string[] {
  return pythonCommentSpans(source).map((span) => span.text)
}

describe("pythonCommentSpans", () => {
  it("finds line and trailing comments", () => {
    expect(texts("# head\nx = 1  # trailing\n")).toEqual(["# head", "# trailing"])
  })

  it("skips hashes inside single, double, triple-quoted and prefixed strings", () => {
    const source = [
      "a = '#'",
      'b = "#\\"#"',
      'c = """',
      "# inside a docstring",
      '"""',
      "d = f'{x}#'",
      "e = rb'#'",
      "f = '''#'''",
    ].join("\n")
    expect(texts(source)).toEqual([])
  })

  it("does not treat an identifier ending in a prefix letter as a string prefix", () => {
    expect(texts("bar = 1 # note\n")).toEqual(["# note"])
  })

  it("stops an unterminated single-line string at the end of its line", () => {
    expect(texts("x = 'open\n# next\n")).toEqual(["# next"])
  })
})
