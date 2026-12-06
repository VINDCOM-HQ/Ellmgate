import { describe, expect, it } from "bun:test"
import { rpmSpecCommentSpans } from "./rpm-spec-lexer"

function texts(source: string): string[] {
  return rpmSpecCommentSpans(source).map((span) => source.slice(span.start, span.end))
}

describe("rpmSpecCommentSpans", () => {
  it("finds whole-line comments in the preamble and %dnl lines", () => {
    expect(texts("# head\nName: x\n  # indented\n%dnl macro comment\n%global a 1\n")).toEqual([
      "# head",
      "# indented",
      "%dnl macro comment",
    ])
  })

  it("finds trailing shell comments only inside shell scriptlets", () => {
    const source = [
      "Summary: a # b",
      "%description",
      "Uses # as text",
      "%install",
      "install -m 0755 a %{buildroot}%{_bindir}/a # why",
      "echo ${#var} '#'",
      "%files",
      "/usr/bin/a",
    ].join("\n")
    expect(texts(source)).toEqual(["# why"])
  })

  it("treats a scriptlet with a non-shell interpreter as opaque apart from comment lines", () => {
    const source =
      "%post -p <lua>\nprint('x') # lua is not shell\n# still a comment line\n%postun -p /bin/sh\nrm -f x # shell\n"
    expect(texts(source)).toEqual(["# still a comment line", "# shell"])
  })

  it("does not take a macro that only starts like a section for a section header", () => {
    expect(texts("%prepare_thing # not\n%build\nmake # yes\n")).toEqual(["# yes"])
  })

  it("keeps every line of a long scriptlet in its section and finds its comments in order", () => {
    const body = Array.from({ length: 20_000 }, (_, index) => `echo ${index}${index % 5000 === 0 ? " # mark" : ""}`)
    const source = ["%install", ...body, "%files", "/usr/bin/a # path, not shell"].join("\n")
    expect(texts(source)).toEqual(["# mark", "# mark", "# mark", "# mark"])
  })
})
