import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const REPO_ROOT = join(import.meta.dir, "..", "..")
const composeText = readFileSync(join(REPO_ROOT, "docker-compose.yml"), "utf8")
const envText = readFileSync(join(REPO_ROOT, ".env.example"), "utf8")

function serviceBlock(name: string, next: string): string {
  const start = composeText.indexOf(`\n  ${name}:\n`)
  const end = composeText.indexOf(`\n  ${next}:\n`, start + 1)
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  return composeText.slice(start, end)
}

function commentAbove(key: string): string {
  const lines = envText.split("\n")
  const index = lines.findIndex((line) => line.startsWith(`${key}=`))
  expect(index).toBeGreaterThan(-1)
  const block: string[] = []
  for (let i = index - 1; i >= 0 && lines[i]?.startsWith("#"); i -= 1) block.unshift(lines[i] ?? "")
  return block.join("\n")
}

describe("Compose passes the public URL, CORS and proxy settings to the containers that read them", () => {
  it("gives the console its CORS origins and reverse-proxy headers", () => {
    const console = serviceBlock("admin-console", "gateway")
    for (const key of ["ADDITIONAL_CORS_ORIGINS", "ADDRESS_HEADER", "PROTOCOL_HEADER", "HOST_HEADER"]) {
      expect(console.includes(`- ${key}=\${${key}:-}`)).toBe(true)
    }
  })

  it("defaults XFF_DEPTH to 1, because adapter-node reads an empty value as NaN and loses every client address", () => {
    expect(serviceBlock("admin-console", "gateway").includes("- XFF_DEPTH=${XFF_DEPTH:-1}")).toBe(true)
    expect(/^XFF_DEPTH=1$/m.test(envText)).toBe(true)
  })

  it("requires GATEWAY_URL for the console and gives the gateway no copy of it", () => {
    expect(serviceBlock("admin-console", "gateway")).toMatch(/- GATEWAY_URL=\$\{GATEWAY_URL:\?[^}]+\}/)
    expect(serviceBlock("gateway", "searxng")).not.toMatch(/- GATEWAY_URL=/)
  })

  it("documents GATEWAY_URL as required and reachable on internal DNS", () => {
    const comment = commentAbove("GATEWAY_URL")
    expect(comment).toContain("REQUIRED")
    expect(comment).toContain("Internal DNS is fine")
    expect(/leave (it )?blank|leave unset/i.test(comment)).toBe(false)
    expect(/^GATEWAY_URL=$/m.test(envText)).toBe(true)
    expect(/direct provider path/i.test(composeText)).toBe(false)
  })
})
