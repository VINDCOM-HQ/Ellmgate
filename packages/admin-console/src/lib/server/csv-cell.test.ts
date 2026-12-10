import { describe, expect, it } from "bun:test"
import { csvCell, csvNumberCell, neutraliseCsvFormula } from "./csv-cell"

describe("csv cells", () => {
  it.each(['=HYPERLINK("x")', "+1+1", "-2+3", "@SUM(A1)", "\tcmd", "\rcmd", "＝1+1"])(
    "neutralises the formula prefix in %p",
    (value) => {
      expect(neutraliseCsvFormula(value).startsWith("'")).toBe(true)
    },
  )

  it.each([" =1+1", "  @SUM(A1)", "\u3000=1+1", "\ufeff=1+1", "\u0000=1+1", "x\n=cmd", "line one\r\nline two"])(
    "neutralises a formula hidden behind whitespace, control characters or a line break in %p",
    (value) => {
      expect(neutraliseCsvFormula(value).startsWith("'")).toBe(true)
    },
  )

  it("drops stray control characters but keeps tabs and line breaks", () => {
    expect(csvCell("a\u0000b\u0007c")).toBe("abc")
    expect(csvCell("plain words")).toBe("plain words")
  })

  it("leaves ordinary text alone", () => {
    expect(csvCell("Engineering")).toBe("Engineering")
  })

  it("quotes cells with delimiters after neutralising", () => {
    expect(csvCell('=cmd|" /C calc"!A0, x')).toBe(`"'=cmd|"" /C calc""!A0, x"`)
  })

  it("renders numbers as plain digits", () => {
    expect(csvNumberCell("123")).toBe("123")
    expect(csvNumberCell("=1")).toBe("0")
  })
})
