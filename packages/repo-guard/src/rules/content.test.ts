import { describe, expect, it } from "bun:test"
import { reviewedLineKey } from "./content"
import { joinParts, lines, ruleContext, runRule } from "../testing/helpers"

const retiredDev = joinParts("ellmgate", ".dev")
const retiredAu = joinParts("vindcom", ".au")
const companyCom = joinParts("vindcom", ".com")

describe("owned-domains", () => {
  it("flags the retired domains in URLs, hosts and addresses", () => {
    const text = [
      `see https://docs.${retiredDev}/start`,
      `docker pull registry.${retiredDev}/engine`,
      `mail security@${retiredAu}`,
    ].join("\n")
    expect(lines(runRule("owned-domains", "README.md", text))).toEqual([1, 2, 3])
  })

  it("allows the company's own site domain", () => {
    const text = `visit https://www.${companyCom}/ or https://${companyCom}/contact`
    expect(runRule("owned-domains", "README.md", text)).toEqual([])
  })

  it("does not flag setting keys, the support domain or reserved examples", () => {
    const text = [
      `"${retiredDev}ServerUrl": "http://127.0.0.1:4096"`,
      `contact support@${companyCom}.au`,
      `https://${companyCom}.au/privacy`,
      "https://example.com/a",
      `not${companyCom}`,
    ].join("\n")
    expect(runRule("owned-domains", "sdks/vscode/package.json", text)).toEqual([])
  })

  it("skips the guard configuration that defines the list", () => {
    expect(runRule("owned-domains", "guard.config.json", `"${retiredDev}"`)).toEqual([])
  })
})

describe("open-source", () => {
  const phrase = joinParts("open", " source")

  it("flags lines that describe the product that way", () => {
    const text = `Ellmgate is an ${phrase} platform\nIt is ${joinParts("open", "-source")} software\n`
    expect(lines(runRule("open-source", "README.md", text))).toEqual([1, 2])
  })

  it("allows negations and third-party context", () => {
    const text = [
      `Ellmgate is fair-code, not ${phrase}.`,
      `Ellmgate is never ${phrase}.`,
      `It bundles third-party ${phrase} libraries listed in THIRD_PARTY_LICENSES.`,
      `Run any ${phrase} model through Ollama.`,
    ].join("\n")
    expect(runRule("open-source", "docs/a.md", text)).toEqual([])
  })
})

describe("brand-hex", () => {
  it("flags legacy brand colours case-insensitively", () => {
    const css = ".a { color: #16A36A; }\n.b { color: #16a36aff; }\n.c { color: var(--primary); }\n"
    expect(lines(runRule("brand-hex", "packages/ui/src/styles/a.css", css))).toEqual([1])
  })
})

describe("private-denylist", () => {
  const context = ruleContext({
    denylist: {
      patterns: [/\bcodename-x\b/i],
      skipPrefixes: ["docs/legal/"],
      reviewedLines: new Set([reviewedLineKey("README.md", "- **Codename-X**, approved")]),
    },
  })

  it("flags matches without printing the pattern", () => {
    const [found] = runRule("private-denylist", "README.md", "mentions Codename-X here\n", context)
    expect(found?.message).toBe("matches private denylist entry #1")
    expect(found?.display).toBe("")
  })

  it("skips listed prefixes and does nothing without an overlay", () => {
    expect(runRule("private-denylist", "docs/legal/a.md", "codename-x\n", context)).toEqual([])
    expect(runRule("private-denylist", "README.md", "codename-x\n")).toEqual([])
  })

  it("skips only the exact reviewed line in the reviewed file", () => {
    const text = "  - **Codename-X**, approved  \n- **Codename-X**, changed\n"
    expect(lines(runRule("private-denylist", "README.md", text, context))).toEqual([2])
    expect(lines(runRule("private-denylist", "docs/other.md", "- **Codename-X**, approved\n", context))).toEqual([1])
  })
})
