import { describe, expect, it } from "bun:test"
import { lines, runRule } from "../testing/helpers"

describe("comments-ts", () => {
  it("flags prose comments with their line numbers", () => {
    const found = runRule("comments-ts", "src/a.ts", "const a = 1\n// explain\nconst b = 2 /* why */\n")
    expect(lines(found)).toEqual([2, 3])
  })

  it("allows toolchain directives and the shebang", () => {
    const source = [
      "#!/usr/bin/env bun",
      '/// <reference types="vite/client" />',
      "// @refresh reload",
      "const x = /*#__PURE__*/ make()",
      "const y = import(/* @vite-ignore */ path)",
    ].join("\n")
    expect(runRule("comments-ts", "src/a.ts", source)).toEqual([])
  })

  it("reports suppressions with their token", () => {
    const [found] = runRule("comments-ts", "src/a.test.ts", "// @ts-expect-error\nconst a: string = 1\n")
    expect(found?.message).toContain("@ts-expect-error")
  })

  it("ignores other languages", () => {
    expect(runRule("comments-ts", "src/a.rs", "// rust\n")).toEqual([])
  })
})

describe("comments-svelte", () => {
  const component = [
    '<script lang="ts">',
    "  // script comment",
    "  let count = $state(0)",
    "</script>",
    "<!-- svelte-ignore a11y_click_events_have_key_events -->",
    "<div onclick={() => count++}>{/* expression comment */ count} // not a comment</div>",
    "<style>",
    "  /* style comment */",
    "  div { color: red; }",
    "</style>",
  ].join("\n")

  it("flags script, markup, expression and style comments", () => {
    expect(lines(runRule("comments-svelte", "src/A.svelte", component))).toEqual([2, 5, 6, 8])
  })

  it("names svelte-ignore as a suppression", () => {
    const found = runRule("comments-svelte", "src/A.svelte", component).find((item) => item.line === 5)
    expect(found?.message).toContain("svelte-ignore")
  })

  it("falls back to a regex scan when the component does not parse", () => {
    const broken = "<script>\n// a\nlet x = {\n</script>\n<!-- b -->\n<div>{#if}</div>\n"
    expect(lines(runRule("comments-svelte", "src/B.svelte", broken))).toEqual([2, 5])
  })
})

describe("comments-rust", () => {
  it("flags line, doc and block comments", () => {
    const source = '/// doc\nfn main() {\n    let s = "// no";\n    /* yes */\n}\n'
    expect(lines(runRule("comments-rust", "src/main.rs", source))).toEqual([1, 4])
  })
})

describe("comments-sql", () => {
  it("flags migration comments but not the Drizzle breakpoint", () => {
    const sql = "-- add table\nCREATE TABLE a (id int);\n--> statement-breakpoint\nSELECT 1; /* note */\n"
    expect(lines(runRule("comments-sql", "migrations/0001_a.sql", sql))).toEqual([1, 4])
  })
})

const PIN = "0123456789abcdef0123456789abcdef01234567"

describe("comments-yaml", () => {
  it("flags YAML comments in production and test files", () => {
    const source = "# header\nkey: value # trailing\n"
    expect(lines(runRule("comments-yaml", "deploy/compose.yml", source))).toEqual([1, 2])
    expect(lines(runRule("comments-yaml", "tests/fixtures/a.yaml", source))).toEqual([1, 2])
  })

  it("flags shell comments inside workflow run blocks", () => {
    const source = "jobs:\n  a:\n    steps:\n      - run: |\n          # why\n          echo hi\n"
    expect(lines(runRule("comments-yaml", ".github/workflows/a.yml", source))).toEqual([5])
  })

  it("allows the action pin annotation, cloud-config and the schema directive", () => {
    const source = [
      "#cloud-config",
      "# yaml-language-server: $schema=https://json.schemastore.org/github-workflow.json",
      "steps:",
      `  - uses: actions/checkout@${PIN} # v7.0.1`,
      `  - uses: "github/codeql-action/init@${PIN}" # v4.2.0`,
    ].join("\n")
    expect(runRule("comments-yaml", ".github/workflows/a.yml", source)).toEqual([])
  })

  it("flags prose after an action pin, a tag pin annotation and a late cloud-config", () => {
    const source = [
      "steps:",
      `  - uses: actions/checkout@${PIN} # pinned because of a bug`,
      "  - uses: actions/checkout@v4 # v4.1.0",
      "#cloud-config",
    ].join("\n")
    expect(lines(runRule("comments-yaml", ".github/workflows/a.yml", source))).toEqual([2, 3, 4])
  })

  it("allows only an exact v<major>.<minor>.<patch> annotation after a full-SHA pin", () => {
    const source = [
      "steps:",
      `  - uses: actions/checkout@${PIN} # v2`,
      `  - uses: actions/checkout@${PIN} # stable`,
      `  - uses: actions/checkout@${PIN} #v7.0.1`,
      `  - uses: actions/checkout@${PIN} # v7.0.1 latest`,
      `  - uses: actions/checkout@${PIN} # v07.0.1`,
      `  - uses: actions/checkout@${PIN} # v7.0.1`,
    ].join("\n")
    expect(lines(runRule("comments-yaml", ".github/workflows/a.yml", source))).toEqual([2, 3, 4, 5, 6])
  })

  it("flags Python comments inside workflow run blocks with shell: python", () => {
    const source =
      "jobs:\n  a:\n    steps:\n      - shell: python\n        run: |\n          # why\n          print('#')\n"
    expect(lines(runRule("comments-yaml", ".github/workflows/a.yml", source))).toEqual([6])
  })
})

describe("comments-shell", () => {
  it("flags shell comments and allows the first-line shebang", () => {
    const source = "#!/usr/bin/env bash\n# why\necho hi # trailing\n"
    expect(lines(runRule("comments-shell", "scripts/a.sh", source))).toEqual([2, 3])
  })

  it("covers git hooks and flags a shebang that is not on line 1", () => {
    expect(lines(runRule("comments-shell", ".githooks/pre-commit", "echo hi\n#!/bin/sh\n"))).toEqual([2])
  })

  it("lexes extensionless scripts with a shell shebang as shell", () => {
    const source = "#!/bin/sh\nset -e\n# why\necho '#' # trailing\n"
    expect(lines(runRule("comments-shell", "packaging/linux/deb/postinst", source))).toEqual([3, 4])
    const bash = "#!/usr/bin/env bash\n# x\n"
    expect(lines(runRule("comments-shell", "packaging/macos/scripts/postinstall", bash))).toEqual([2])
    expect(runRule("comments-shell", "packaging/linux/deb/conffiles", "# not a script\n/etc/a\n")).toEqual([])
    expect(runRule("comments-shell", "tools/run", "#!/usr/bin/env python3\n# x\n")).toEqual([])
  })
})

describe("comments-rpm-spec", () => {
  it("flags comment lines and %dnl anywhere and shell comments in scriptlets, not macros or strings", () => {
    const source = [
      "%global name_x %{nil}",
      "# preamble comment",
      "Name: x",
      "%description",
      "Text with a # in it",
      "%build",
      "make %{?_smp_mflags} # trailing",
      'echo "#not"',
      "%dnl dropped",
      "%post -p <lua>",
      "print('#') -- lua",
      "%files",
      "%{_bindir}/x",
    ].join("\n")
    expect(lines(runRule("comments-rpm-spec", "packaging/x.spec", source))).toEqual([2, 7, 9])
  })
})

describe("comments-powershell", () => {
  it("flags comments and allows #Requires", () => {
    const source = "#Requires -Version 7\n<# help #>\nWrite-Output 1 # note\n"
    expect(lines(runRule("comments-powershell", "scripts/a.ps1", source))).toEqual([2, 3])
  })
})

describe("comments-toml", () => {
  it("flags comments outside strings", () => {
    const source = '# header\n[package]\nname = "#x" # trailing\n'
    expect(lines(runRule("comments-toml", "crates/a/Cargo.toml", source))).toEqual([1, 3])
  })
})

describe("comments-dockerfile", () => {
  it("flags comment lines and allows leading parser directives", () => {
    const source = "# syntax=docker/dockerfile:1\nFROM base\n# why\nRUN echo hi # shell\n"
    expect(lines(runRule("comments-dockerfile", "deploy/Dockerfile", source))).toEqual([3])
    expect(lines(runRule("comments-dockerfile", "deploy/app.Dockerfile", "# x\nFROM base\n"))).toEqual([1])
  })
})

describe("hash comment scope", () => {
  it("does not cover env templates, gitignore or other formats", () => {
    const comment = "# documented setting\nKEY=value\n"
    expect(runRule("comments-shell", ".env.example", comment)).toEqual([])
    expect(runRule("comments-yaml", ".env.example", comment)).toEqual([])
    expect(runRule("comments-shell", ".gitignore", comment)).toEqual([])
    expect(runRule("comments-toml", "config.toml.example", comment)).toEqual([])
    expect(runRule("comments-shell", "script.py", comment)).toEqual([])
  })
})

describe("suppressions", () => {
  it("flags suppressions inside comments in test files too", () => {
    expect(lines(runRule("suppressions", "src/a.test.ts", "// eslint-disable-next-line\nconst a = 1\n"))).toEqual([1])
  })

  it("does not flag suppression words inside strings", () => {
    expect(runRule("suppressions", "src/a.ts", 'const token = "@ts-ignore"\n')).toEqual([])
  })

  it("flags hash-comment suppressions in YAML and shell", () => {
    const yaml = "steps:\n  - run: echo hi # nosemgrep\n  - run: echo trufflehog:ignore\n"
    expect(lines(runRule("suppressions", ".github/workflows/a.yml", yaml))).toEqual([2])
  })

  it("flags Rust scanner suppressions", () => {
    const source = 'let k = "x"; // trufflehog:ignore\n'
    expect(lines(runRule("suppressions", "src/lib.rs", source))).toEqual([1])
  })
})
