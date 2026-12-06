import { describe, expect, it } from "bun:test"
import { ATTACHMENTS_OMITTED_HEADER, attachmentsOmittedFrom, attachmentsOmittedText } from "./attachment-notice"

function headers(value?: string): Headers {
  return new Headers(value === undefined ? {} : { [ATTACHMENTS_OMITTED_HEADER]: value })
}

describe("attachment notice", () => {
  it("reads a positive count of files left out", () => {
    expect(attachmentsOmittedFrom(headers("2"))).toBe(2)
    expect(attachmentsOmittedFrom(headers(" 1 "))).toBe(1)
  })

  it("ignores an absent, zero or malformed header", () => {
    expect(attachmentsOmittedFrom(headers())).toBeNull()
    for (const bad of ["0", "", "-1", "1.5", "two", "9999999"]) {
      expect(attachmentsOmittedFrom(headers(bad))).toBeNull()
    }
  })

  it("tells the user how many earlier files were left out", () => {
    expect(attachmentsOmittedText(1)).toContain("1 file attached earlier")
    expect(attachmentsOmittedText(3)).toContain("3 files attached earlier")
    expect(attachmentsOmittedText(3)).toContain("Attach them again")
  })
})
