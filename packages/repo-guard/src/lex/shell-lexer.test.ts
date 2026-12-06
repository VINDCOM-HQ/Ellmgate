import { describe, expect, it } from "bun:test"
import { shellCommentSpans } from "./shell-lexer"

function texts(source: string): string[] {
  return shellCommentSpans(source).map((span) => span.text)
}

describe("shellCommentSpans", () => {
  it("finds full-line and trailing comments", () => {
    expect(texts("# header\necho hi # trailing\n\t# tabbed\n")).toEqual(["# header", "# trailing", "# tabbed"])
  })

  it("treats a hash after a control operator as a comment", () => {
    expect(texts("true;# after semicolon\nfalse &&# after and\n( # in subshell\n)\n")).toEqual([
      "# after semicolon",
      "# after and",
      "# in subshell",
    ])
  })

  it("ignores a hash that does not start a word", () => {
    expect(texts("echo a#b\nurl=https://example.com/#frag\ncurl --data x#y\nx=#value\n")).toEqual([])
  })

  it("ignores hashes inside single, double and ANSI-C quotes", () => {
    expect(texts("echo '# no'\necho \"# no\"\necho $'# no \\' still'\necho $\"# no\"\n")).toEqual([])
  })

  it("ignores the parameter forms that use a hash", () => {
    const source = 'echo $# ${#items[@]} ${path#prefix} ${path##*/} "${name%#}" ${#}\n'
    expect(texts(source)).toEqual([])
  })

  it("ignores hashes inside arithmetic expansion and arithmetic commands", () => {
    expect(texts("echo $(( 16#ff + 2 ))\n(( base = 8#17 ))\n")).toEqual([])
  })

  it("finds comments inside command substitution but not in nested quotes", () => {
    const source = 'value="$(printf "%s" "#x" # inner\n)"\n'
    expect(texts(source)).toEqual(["# inner"])
  })

  it("ignores an escaped hash and a hash inside backticks", () => {
    expect(texts("echo \\# literal\necho `printf '#'`\n")).toEqual([])
  })

  it("treats heredoc bodies as content, quoted and indented delimiters included", () => {
    const source = [
      "cat <<EOF # after the operator",
      "# body line",
      "EOF",
      "cat <<'RAW'",
      "# raw body $#",
      "RAW",
      'cat <<-"TABBED"',
      "\t# tabbed body",
      "\tTABBED",
      "cat <<\\ESC",
      "# escaped delimiter body",
      "ESC",
      "# after heredocs",
    ].join("\n")
    expect(texts(source)).toEqual(["# after the operator", "# after heredocs"])
  })

  it("reads two heredocs started on one line in order", () => {
    const source = "paste <<ONE <<TWO\n# one\nONE\n# two\nTWO\n# real\n"
    expect(texts(source)).toEqual(["# real"])
  })

  it("does not take a here-string for a heredoc", () => {
    expect(texts('read -r x <<< "$y"\n# real\n')).toEqual(["# real"])
  })

  it("handles case patterns", () => {
    const source = 'case "$1" in\n  a#b) echo one ;;\n  \\#*) echo two ;;\n  *) echo three ;; # end\nesac\n'
    expect(texts(source)).toEqual(["# end"])
  })

  it("reports the shebang as a span for the rule to allow", () => {
    expect(texts("#!/usr/bin/env bash\necho hi\n")).toEqual(["#!/usr/bin/env bash"])
  })

  it("keeps CRLF out of the span text", () => {
    expect(texts("echo hi # note\r\necho bye\r\n")).toEqual(["# note"])
  })
})
