import { describe, expect, test } from "bun:test"
import { fromBase64Url, toBase64Url } from "./base64url"

describe("toBase64Url", () => {
  test("uses the url alphabet and drops padding", () => {
    expect(toBase64Url("hello")).toBe("aGVsbG8")
    expect(toBase64Url("??>")).toBe("Pz8-")
    expect(toBase64Url("???")).toBe("Pz8_")
    expect(toBase64Url("")).toBe("")
  })

  test("encodes the utf-8 bytes of the text", () => {
    expect(toBase64Url("é")).toBe("w6k")
  })
})

describe("fromBase64Url", () => {
  test("restores unicode text and paths", () => {
    const samples = ["C:\\Users\\dev\\project", "/home/dev/项目", "emoji 🚀 test", "a", "ab", "abc"]
    samples.forEach((sample) => expect(fromBase64Url(toBase64Url(sample))).toBe(sample))
  })

  test("also reads padded standard base64", () => {
    expect(fromBase64Url("aGVsbG8=")).toBe("hello")
    expect(fromBase64Url("Pz8+")).toBe("??>")
  })
})
