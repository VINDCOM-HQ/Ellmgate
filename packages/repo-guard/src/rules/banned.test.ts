import { describe, expect, it } from "bun:test"
import { lines, runRule } from "../testing/helpers"
import { testRegions } from "./banned-rust"
import { maskedRust } from "../lex/rust-lexer"

describe("banned-ts", () => {
  it("flags any, console output, debugger, eval and the Function constructor", () => {
    const source = [
      "const a: any = 1",
      "console.log(a)",
      "console.error(a)",
      "debugger",
      "eval('1')",
      "const f = new Function('return 1')",
      "const g = Function('return 2')",
    ].join("\n")
    expect(lines(runRule("banned-ts", "src/a.ts", source))).toEqual([1, 2, 4, 5, 6, 7])
  })

  it("allows console output in tests but still bans any", () => {
    const source = "console.log('debug')\nconst value = 1 as any\n"
    expect(lines(runRule("banned-ts", "src/a.test.ts", source))).toEqual([2])
  })

  it("does not flag words in strings or property names", () => {
    const source = 'const text = "any console.log"\nconst o = { any: 1, eval: 2 }\no.eval\n'
    expect(runRule("banned-ts", "src/a.ts", source)).toEqual([])
  })

  it("checks Svelte script blocks with offsets mapped to the component", () => {
    const component = '<script lang="ts">\n  let v: any = 1\n  console.debug(v)\n</script>\n<p>{v}</p>\n'
    expect(lines(runRule("banned-ts", "src/A.svelte", component))).toEqual([2, 3])
  })
})

describe("banned-svelte", () => {
  it("flags {@html}", () => {
    const component = "<script>\n  let { html } = $props()\n</script>\n<div>{@html html}</div>\n"
    expect(lines(runRule("banned-svelte", "src/A.svelte", component))).toEqual([4])
  })
})

describe("banned-rust", () => {
  const source = [
    "#![allow(dead_code)]",
    "#[allow(clippy::too_many_arguments)]",
    "#[expect(unused)]",
    "fn run() -> Result<(), E> {",
    "    let a = x.unwrap();",
    '    let b = y.expect("present");',
    '    let text = "z.unwrap() inside a string";',
    "    // panic! in a comment",
    '    panic!("boom");',
    "    todo!();",
    "    dbg!(a);",
    "    unsafe { do_it() }",
    "    Ok(())",
    "}",
    "#[cfg(test)]",
    "mod tests {",
    "    #[test]",
    "    fn t() { Some(1).unwrap(); panic!(); }",
    "}",
    "fn after() { q.unwrap(); }",
  ].join("\n")

  it("flags banned tokens outside cfg(test) and outside strings and comments", () => {
    expect(lines(runRule("banned-rust", "src/lib.rs", source))).toEqual([1, 2, 3, 5, 6, 9, 10, 11, 12, 20])
  })

  it("skips test files entirely", () => {
    expect(runRule("banned-rust", "src/lib_tests.rs", source)).toEqual([])
  })

  it("covers cfg(test) items with attributes and nested braces", () => {
    const code = "#[cfg(test)]\n#[allow(x)]\nmod t { fn a() { if b { c(); } } }\nfn d() {}\n"
    const masked = maskedRust(code)
    const [region] = testRegions(masked)
    expect(code.slice(region?.start ?? 0, region?.end ?? 0)).toContain("mod t")
    expect(code.slice(region?.end ?? 0)).toContain("fn d()")
  })

  it("ignores lint names that only contain the word unsafe", () => {
    expect(runRule("banned-rust", "src/lib.rs", "#![forbid(unsafe_code)]\n")).toEqual([])
  })
})

describe("banned-shell", () => {
  it("flags downloads piped to a shell", () => {
    const dockerfile =
      "FROM x\nRUN curl -fsSL https://example.com/install.sh | bash\nRUN wget -qO- https://example.com/i | sudo sh\n"
    expect(lines(runRule("banned-shell", "Dockerfile", dockerfile))).toEqual([2, 3])
  })

  it("flags raw bunx and npx only in hooks and CI", () => {
    const workflow = "jobs:\n  a:\n    steps:\n      - run: bunx prettier --check .\n      - run: npx tsc\n"
    expect(lines(runRule("banned-shell", ".github/workflows/a.yml", workflow))).toEqual([4, 5])
    expect(runRule("banned-shell", "docs/a.yml", workflow)).toEqual([])
    expect(lines(runRule("banned-shell", ".githooks/pre-commit", "#!/bin/sh\nbunx lint-staged\n"))).toEqual([2])
  })

  it("does not flag pinned runs", () => {
    expect(runRule("banned-shell", ".github/workflows/a.yml", "- run: bun run guard:repo\n")).toEqual([])
  })
})

describe("control-bytes", () => {
  it("flags a raw NUL byte in a Svelte file", () => {
    const nul = String.fromCharCode(0)
    const found = runRule("control-bytes", "src/A.svelte", `<script>\nconst key = \`a${nul}b\`\n</script>\n`)
    expect(lines(found)).toEqual([2])
    expect(found[0]?.message).toContain("0x00")
  })

  it("allows tabs, newlines, carriage returns and form feeds", () => {
    expect(runRule("control-bytes", "src/a.ts", "a\tb\r\nc\fd\n")).toEqual([])
  })

  it("flags escape and delete bytes", () => {
    const text = `a${String.fromCharCode(0x1b)}[0m\nb${String.fromCharCode(0x7f)}\n`
    expect(lines(runRule("control-bytes", "src/a.rs", text))).toEqual([1, 2])
  })

  it("ignores binary formats", () => {
    expect(runRule("control-bytes", "assets/a.png", new Uint8Array([0x89, 0x50, 0x00, 0x01]))).toEqual([])
  })
})
