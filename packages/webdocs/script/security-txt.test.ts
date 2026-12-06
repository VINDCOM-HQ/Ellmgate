import { afterEach, describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { DOCS_SECURITY_TXT, SECURITY_TXT_PATH, buildSecurityTxt, writeSecurityTxt } from "./security-txt"

const BUILT_AT = new Date("2026-12-03T00:00:00.000Z")
const scratch: ScratchDir[] = []

function fields(text: string): Map<string, string[]> {
  const result = new Map<string, string[]>()
  for (const line of text.trimEnd().split("\n")) {
    const separator = line.indexOf(": ")
    const name = line.slice(0, separator)
    result.set(name, [...(result.get(name) ?? []), line.slice(separator + 2)])
  }
  return result
}

afterEach(() => {
  scratch.splice(0).forEach(removeScratchDirSync)
})

describe("buildSecurityTxt", () => {
  it("points researchers at the VINDCOM security disclosure policy with every RFC 9116 field", () => {
    const text = buildSecurityTxt(DOCS_SECURITY_TXT, BUILT_AT)
    const parsed = fields(text)
    expect(parsed.get("Contact")).toEqual(["https://vindcom.com/security"])
    expect(parsed.get("Policy")).toEqual(["https://vindcom.com/security"])
    expect(parsed.get("Canonical")).toEqual(["https://docs.ellmgate.ai/.well-known/security.txt"])
    expect(parsed.get("Preferred-Languages")).toEqual(["en"])
    expect(text.endsWith("\n")).toBe(true)
  })

  it("expires less than a year after the build", () => {
    const expires = new Date(fields(buildSecurityTxt(DOCS_SECURITY_TXT, BUILT_AT)).get("Expires")?.[0] ?? "")
    const days = (expires.getTime() - BUILT_AT.getTime()) / 86_400_000
    expect(days).toBeGreaterThan(300)
    expect(days).toBeLessThan(365)
  })

  it("refuses contacts and URLs that are not https or mailto", () => {
    expect(() => buildSecurityTxt({ ...DOCS_SECURITY_TXT, contacts: [] }, BUILT_AT)).toThrow()
    expect(() => buildSecurityTxt({ ...DOCS_SECURITY_TXT, contacts: ["http://example.com"] }, BUILT_AT)).toThrow()
    expect(() => buildSecurityTxt({ ...DOCS_SECURITY_TXT, policyUrl: "http://example.com" }, BUILT_AT)).toThrow()
  })
})

describe("writeSecurityTxt", () => {
  it("writes the file under .well-known in the build output", () => {
    const dir = createScratchDirSync("webdocs-security-txt")
    scratch.push(dir)
    const target = writeSecurityTxt(dir.path, DOCS_SECURITY_TXT, BUILT_AT)
    expect(target).toBe(join(dir.path, SECURITY_TXT_PATH))
    expect(readFileSync(target, "utf8")).toBe(buildSecurityTxt(DOCS_SECURITY_TXT, BUILT_AT))
  })
})
