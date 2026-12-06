import { describe, expect, it } from "bun:test"
import { lexYaml, yamlCommentSpans } from "./yaml-lexer"

function texts(source: string): string[] {
  return yamlCommentSpans(source).map((span) => span.text)
}

describe("yamlCommentSpans", () => {
  it("finds full-line, indented and trailing comments", () => {
    const source = "# header\nkey: value # trailing\nlist:\n  # indented\n  - item\n"
    expect(texts(source)).toEqual(["# header", "# trailing", "# indented"])
  })

  it("ignores a hash that is not preceded by whitespace", () => {
    expect(texts("url: https://example.com/a#frag\nkey: a#b\nanchor: x#\n")).toEqual([])
  })

  it("ignores hashes inside single and double quoted scalars", () => {
    const source = "color: \"#fff\"\nother: '#000'\nescaped: \"a \\\" # b\"\ndoubled: 'it''s # here'\n"
    expect(texts(source)).toEqual([])
  })

  it("finds a comment after a quoted scalar", () => {
    expect(texts('color: "#fff" # brand\n')).toEqual(["# brand"])
  })

  it("follows quoted scalars across lines", () => {
    const source = 'text: "first line\n  # still the scalar\n  end" # after\n'
    expect(texts(source)).toEqual(["# after"])
  })

  it("treats an apostrophe inside a plain scalar as text", () => {
    expect(texts("name: don't stop # note\nnext: it's fine\n")).toEqual(["# note"])
  })

  it("treats block scalar bodies as content and ends them on dedent", () => {
    const source = [
      "script: |",
      "  # body comment",
      "  echo '#'",
      "",
      "  # still body after a blank line",
      "# real comment",
      "folded: >- # header comment",
      "    # folded body",
      "keep: |+2",
      "    # explicit indentation body",
      "after: 1 # trailing",
    ].join("\n")
    expect(texts(source)).toEqual(["# real comment", "# header comment", "# trailing"])
  })

  it("ends an empty block scalar at the next sibling key", () => {
    expect(texts("empty: |\nnext: value # here\n")).toEqual(["# here"])
  })

  it("uses the key column of sequence entries for block scalars", () => {
    const source = "steps:\n  - run: |\n      # body\n    name: x # after\n"
    expect(texts(source)).toEqual(["# after"])
  })

  it("handles anchors, tags and flow collections", () => {
    const source =
      "base: &anchor |\n  # body\nlist: [a, '#b', c] # flow\nmap: {k: \"#v\"} # map\ntagged: !!str |\n  # tagged body\n"
    expect(texts(source)).toEqual(["# flow", "# map"])
  })

  it("does not take a pipe inside a plain scalar for a block header", () => {
    expect(texts("cmd: a | b # pipe\n")).toEqual(["# pipe"])
  })

  it("records block scalars with their key and body lines", () => {
    const lex = lexYaml("jobs:\n  - run: |\n      echo hi\n    shell: bash\n")
    expect(lex.blocks).toEqual([
      { key: "run", keyColumn: 4, headerLine: 1, firstLine: 2, endLine: 3, contentIndent: 6 },
    ])
  })

  it("finds document marker comments and keeps CRLF out of span text", () => {
    expect(texts("--- # doc\r\nkey: v # note\r\n")).toEqual(["# doc", "# note"])
  })
})
