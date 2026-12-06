import { describe, expect, test } from "bun:test"
import { joinSpeech, nextInterimStep, splitResults, unseenWords } from "./speech-transcript"

const result = (transcript: string, isFinal: boolean) => ({ 0: { transcript }, isFinal })

describe("joinSpeech", () => {
  test("adds a space between words but not before punctuation", () => {
    expect(joinSpeech("hello", " world ")).toBe("hello world")
    expect(joinSpeech("hello", ", there")).toBe("hello, there")
    expect(joinSpeech("", "  first ")).toBe("first")
    expect(joinSpeech("same", "   ")).toBe("same")
    expect(joinSpeech("ends with space ", "next")).toBe("ends with space next")
  })
})

describe("unseenWords", () => {
  test("returns the words after a matching prefix", () => {
    expect(unseenWords("open the", "open the file now")).toBe("file now")
    expect(unseenWords("", " fresh  start ")).toBe("fresh start")
  })

  test("returns nothing when the hypothesis diverges or is shorter", () => {
    expect(unseenWords("open the", "close the file")).toBe("")
    expect(unseenWords("open the file", "open the")).toBe("")
    expect(unseenWords("open", "   ")).toBe("")
  })
})

describe("splitResults", () => {
  test("joins finals and keeps the latest interim hypothesis", () => {
    expect(
      splitResults([result("one", true), result("two", true), result("thr", false), result(" three ", false)]),
    ).toEqual({
      final: "one two",
      hypothesis: "three",
    })
    expect(splitResults([result("  ", false)])).toEqual({ final: "", hypothesis: "" })
  })
})

describe("nextInterimStep", () => {
  test("shows growing or first suffixes", () => {
    expect(nextInterimStep("hello", "", undefined)).toEqual({ kind: "show", suffix: "hello" })
    expect(nextInterimStep("hello there", "hello", undefined)).toEqual({ kind: "show", suffix: "hello there" })
    expect(nextInterimStep("", "", undefined)).toEqual({ kind: "show", suffix: "" })
  })

  test("holds a shrinking suffix until it repeats", () => {
    expect(nextInterimStep("hel", "hello", undefined)).toEqual({ kind: "hold", shrink: "hel" })
    expect(nextInterimStep("hel", "hello", "hel")).toEqual({ kind: "show", suffix: "hel" })
    expect(nextInterimStep("", "hello", undefined)).toEqual({ kind: "hold", shrink: "" })
    expect(nextInterimStep("", "hello", "")).toEqual({ kind: "show", suffix: "" })
  })
})
