import { describe, expect, it } from "bun:test"
import { spanOf } from "./span"
import { isPowershellDirective, powershellCommentSpans } from "./powershell-lexer"

function texts(source: string): string[] {
  return powershellCommentSpans(source).map((span) => span.text)
}

describe("powershellCommentSpans", () => {
  it("finds line and block comments", () => {
    const source = "# line\nGet-Item . # trailing\n<# block\n   over lines #>\nGet-Item <# inline #> .\n"
    expect(texts(source)).toEqual(["# line", "# trailing", "<# block\n   over lines #>", "<# inline #>"])
  })

  it("ignores hashes inside strings, doubled quotes and escapes", () => {
    const source = '\'# single\' "# double" \'it\'\'s # x\' "a `" # b" "x ""#"" y"\n'
    expect(texts(source)).toEqual([])
  })

  it("ignores hashes inside here-strings", () => {
    const source = "$a = @'\n# literal\n'@\n$b = @\"\n# expandable $x\n\"@\n# real\n"
    expect(texts(source)).toEqual(["# real"])
  })

  it("ignores a hash that does not start a token, an escaped hash and braced variables", () => {
    expect(texts("Write-Output a#b `#c ${my#var}\n")).toEqual([])
  })

  it("finds comments inside subexpressions of expandable strings", () => {
    expect(texts('"value $(Get-Date # inner\n)"\n')).toEqual(["# inner"])
  })

  it("handles typographic quotes", () => {
    expect(texts("Write-Output ‘# quoted’\n")).toEqual([])
  })
})

describe("isPowershellDirective", () => {
  it("accepts #Requires and a first-line shebang", () => {
    expect(isPowershellDirective(spanOf("#Requires -Version 7", 0, 20))).toBe(true)
    expect(isPowershellDirective(spanOf("#requires -RunAsAdministrator", 0, 29))).toBe(true)
    expect(isPowershellDirective(spanOf("#!/usr/bin/env pwsh", 0, 19))).toBe(true)
  })

  it("rejects prose, regions and help blocks", () => {
    expect(isPowershellDirective(spanOf("# Requires admin", 0, 16))).toBe(false)
    expect(isPowershellDirective(spanOf("#region Setup", 0, 13))).toBe(false)
    expect(isPowershellDirective(spanOf("<# .SYNOPSIS #>", 0, 15))).toBe(false)
    expect(isPowershellDirective({ start: 5, end: 10, text: "#!/bin/pwsh" })).toBe(false)
  })
})
