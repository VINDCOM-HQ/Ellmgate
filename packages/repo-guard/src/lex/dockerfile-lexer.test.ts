import { describe, expect, it } from "bun:test"
import { dockerfileCommentSpans, isDockerfileDirective } from "./dockerfile-lexer"

function texts(source: string): string[] {
  return dockerfileCommentSpans(source).map((span) => span.text)
}

function flagged(source: string): string[] {
  return dockerfileCommentSpans(source)
    .filter((span) => !isDockerfileDirective(span, source))
    .map((span) => span.text)
}

describe("dockerfileCommentSpans", () => {
  it("finds lines whose first non-space character is a hash", () => {
    const source = "# header\nFROM base\nRUN a \\\n  # inside a continuation\n  && b\n    # indented\n"
    expect(texts(source)).toEqual(["# header", "# inside a continuation", "# indented"])
  })

  it("leaves hashes after an instruction to the shell", () => {
    expect(texts('FROM base\nRUN echo "#x" # shell comment\nLABEL a="#b"\n')).toEqual([])
  })

  it("treats heredoc bodies as content", () => {
    const source = "FROM base\nRUN <<EOF\n# shell body\nEOF\nCOPY <<-'CONF' /etc/x\n\t# config body\n\tCONF\n# real\n"
    expect(texts(source)).toEqual(["# real"])
  })
})

describe("Dockerfile parser directives", () => {
  it("allows syntax, escape and check directives at the top", () => {
    const source = "# syntax=docker/dockerfile:1\n#escape=`\n# check=error=true\nFROM base\n"
    expect(flagged(source)).toEqual([])
  })

  it("flags directive-shaped lines after the first other line", () => {
    const source = "# syntax=docker/dockerfile:1\n\n# escape=`\nFROM base\n# syntax=other\n"
    expect(flagged(source)).toEqual(["# escape=`", "# syntax=other"])
  })

  it("flags unknown directives and prose", () => {
    expect(flagged("# foo=bar\n# a note\nFROM base\n")).toEqual(["# foo=bar", "# a note"])
  })
})
