import { describe, expect, it } from "bun:test"
import { isToolchainDirective, suppressionToken } from "./span"
import { tsCommentSpans } from "./ts-comments"

function texts(source: string, name = "file.ts"): string[] {
  return tsCommentSpans(source, name).map((span) => span.text)
}

describe("tsCommentSpans", () => {
  it("finds leading, trailing and end-of-file comments once each", () => {
    const source = "// first\nconst a = 1 /* trailing */\nfunction f() {\n  // inside empty body\n}\n// last\n"
    expect(texts(source)).toEqual(["// first", "/* trailing */", "// inside empty body", "// last"])
  })

  it("skips the shebang", () => {
    expect(texts("#!/usr/bin/env bun\nconst a = 1\n")).toEqual([])
  })

  it("finds JSX expression comments but not JSX text", () => {
    const source = "export const A = () => <div>{/* hidden */}https://example.com // text</div>\n"
    expect(texts(source, "a.tsx")).toEqual(["/* hidden */"])
  })

  it("ignores comment markers in strings, templates and regular expressions", () => {
    const source = 'const a = "//x"\nconst b = `/* ${a} // */`\nconst c = /\\/\\/.*/\n'
    expect(texts(source)).toEqual([])
  })

  it("finds JSDoc blocks", () => {
    expect(texts("/** docs */\nexport function f() {}\n")).toEqual(["/** docs */"])
  })

  it("finds comments in empty argument lists and arrays", () => {
    expect(texts("f(/* nothing */)\nconst xs = [\n  // none\n]\n")).toEqual(["/* nothing */", "// none"])
  })
})

describe("toolchain directives", () => {
  it("accepts the allowed directives", () => {
    expect(isToolchainDirective('/// <reference types="vite/client" />')).toBe(true)
    expect(isToolchainDirective("/*#__PURE__*/")).toBe(true)
    expect(isToolchainDirective("/* @__PURE__ */")).toBe(true)
    expect(isToolchainDirective("/* @vite-ignore */")).toBe(true)
    expect(isToolchainDirective("// @refresh reload")).toBe(true)
    expect(isToolchainDirective("/** @jsxImportSource solid-js */")).toBe(true)
  })

  it("rejects prose and suppressions", () => {
    expect(isToolchainDirective("// TODO fix")).toBe(false)
    expect(isToolchainDirective("// @ts-ignore")).toBe(false)
    expect(isToolchainDirective("/* @vite-ignore because */")).toBe(false)
  })

  it("names suppression tokens", () => {
    expect(suppressionToken("// @ts-expect-error")).toBe("@ts-expect-error")
    expect(suppressionToken("/* eslint-disable no-console */")).toBe("eslint-disable")
    expect(suppressionToken("<!-- svelte-ignore a11y_click -->")).toBe("svelte-ignore")
    expect(suppressionToken("# nosemgrep")).toBe("nosemgrep")
    expect(suppressionToken("// plain comment")).toBeNull()
  })
})
