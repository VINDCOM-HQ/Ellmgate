import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { SandboxPolicy } from "@vindcom/platform-core/security/sandbox-policy"

const pageSource = readFileSync(join(import.meta.dir, "Configuration.svelte"), "utf8")
const strict = { mode: "strict" as const, allowNetwork: false, allowHosts: [], allowPaths: [] }
const off = { mode: "off" as const, allowNetwork: true, allowHosts: [], allowPaths: [] }

describe("Sandbox help troubleshooting", () => {
  it("does not blame an Off policy at a stronger scope, because the strictest matched mode wins", () => {
    const resolution = SandboxPolicy.resolve({
      userId: "person@example.com",
      groupIds: ["grp"],
      hostname: "laptop-1",
      entries: [
        { scope: "hostname", scopeId: "laptop-1", spec: off },
        { scope: "group", scopeId: "grp", spec: strict },
      ],
    })
    expect(resolution.spec.mode).toBe("strict")
    expect(/conflicting policy with mode/i.test(pageSource)).toBe(false)
    expect(pageSource.includes("No policy matches this user")).toBe(true)
  })
})
