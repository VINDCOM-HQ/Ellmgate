import { describe, expect, it } from "bun:test"
import { lines, runRule } from "../testing/helpers"
import { isTestOnlyCfgText, parseCfgPredicate } from "./rust-cfg"

describe("rust cfg predicates", () => {
  it("parses nested calls, options and key-value pairs", () => {
    expect(parseCfgPredicate('any(test, feature = "testing")')).toEqual({
      kind: "call",
      name: "any",
      args: [
        { kind: "option", name: "test", value: null },
        { kind: "option", name: "feature", value: "testing" },
      ],
    })
  })

  it("returns null for malformed predicates", () => {
    expect(parseCfgPredicate("any(test,")).toBeNull()
    expect(parseCfgPredicate("feature =")).toBeNull()
    expect(parseCfgPredicate("test extra")).toBeNull()
  })

  it("treats test, all(test, ...) and any(test, test features) as test only", () => {
    expect(isTestOnlyCfgText("test")).toBe(true)
    expect(isTestOnlyCfgText("all(test, unix)")).toBe(true)
    expect(isTestOnlyCfgText("all(test, not(debug_assertions))")).toBe(true)
    expect(isTestOnlyCfgText('any(test, feature = "testing")')).toBe(true)
    expect(isTestOnlyCfgText('any(test, feature = "test-support")')).toBe(true)
    expect(isTestOnlyCfgText('any(test, feature = "testing", feature = "insecure-test-storage")')).toBe(true)
  })

  it("keeps predicates that also select production builds", () => {
    expect(isTestOnlyCfgText("unix")).toBe(false)
    expect(isTestOnlyCfgText("not(test)")).toBe(false)
    expect(isTestOnlyCfgText('any(test, target_os = "macos")')).toBe(false)
    expect(isTestOnlyCfgText("any(test, not(unix))")).toBe(false)
    expect(isTestOnlyCfgText('any(test, feature = "os-keystore")')).toBe(false)
    expect(isTestOnlyCfgText('any(feature = "testing")')).toBe(false)
    expect(isTestOnlyCfgText('feature = "testing"')).toBe(false)
    expect(isTestOnlyCfgText('any(test, feature = "attestation")')).toBe(false)
  })
})

describe("banned-rust test regions from compound cfg", () => {
  it("skips items gated by all(test, ...) and any(test, testing feature)", () => {
    const source = [
      "#[cfg(all(test, unix))]",
      "fn a() { x.unwrap(); }",
      '#[cfg(any(test, feature = "testing"))]',
      "#[derive(Debug)]",
      "struct B { c: u8 }",
      '#[cfg(any(test, feature = "testing"))]',
      'impl B { fn d(&self) { y.expect("e"); } }',
      "fn prod() { z.unwrap(); }",
    ].join("\n")
    expect(lines(runRule("banned-rust", "src/lib.rs", source))).toEqual([8])
  })

  it("still flags items gated by predicates that reach production", () => {
    const source = [
      '#[cfg(any(test, target_os = "macos"))]',
      "fn a() { x.unwrap(); }",
      "#[cfg(not(test))]",
      "fn b() { y.unwrap(); }",
    ].join("\n")
    expect(lines(runRule("banned-rust", "src/lib.rs", source))).toEqual([2, 4])
  })

  it("treats an inner test-only cfg as covering the rest of the file", () => {
    const source = [
      '#![cfg(any(test, feature = "test-support"))]',
      "fn a() { x.unwrap(); }",
      "fn b() { panic!(); }",
    ].join("\n")
    expect(runRule("banned-rust", "src/support.rs", source)).toEqual([])
    const production = source.replace('#![cfg(any(test, feature = "test-support"))]', "#![cfg(unix)]")
    expect(lines(runRule("banned-rust", "src/support.rs", production))).toEqual([2, 3])
  })

  it("ignores cfg text that only appears inside a string", () => {
    const source = ['const S: &str = "#[cfg(test)]";', "fn a() { x.unwrap(); }"].join("\n")
    expect(lines(runRule("banned-rust", "src/lib.rs", source))).toEqual([2])
  })
})
