import { describe, expect, it } from "bun:test"
import { AgentsMd } from "./agents-md"

describe("AgentsMd.Content", () => {
  it("strips a leading byte order mark and converts CRLF to LF", () => {
    expect(AgentsMd.Content.parse("﻿# Rules\r\nUse tests.\r\n")).toBe("# Rules\nUse tests.\n")
  })

  it("keeps a byte order mark that is not at the start", () => {
    expect(AgentsMd.Content.parse("a﻿b")).toBe("a﻿b")
  })

  it("rejects NUL characters", () => {
    expect(AgentsMd.Content.safeParse("ok\u0000bad").success).toBe(false)
  })

  it("rejects empty and whitespace-only content", () => {
    expect(AgentsMd.Content.safeParse("").success).toBe(false)
    expect(AgentsMd.Content.safeParse("﻿").success).toBe(false)
    expect(AgentsMd.Content.safeParse(" \r\n\t").success).toBe(false)
  })

  it("accepts exactly 65536 UTF-8 bytes and rejects one more", () => {
    expect(AgentsMd.Content.safeParse("a".repeat(65536)).success).toBe(true)
    expect(AgentsMd.Content.safeParse("a".repeat(65537)).success).toBe(false)
  })

  it("measures multi-byte characters in bytes, not characters", () => {
    const fourByte = "\u{1F600}"
    expect(AgentsMd.contentByteLength(fourByte)).toBe(4)
    expect(AgentsMd.Content.safeParse(fourByte.repeat(16384)).success).toBe(true)
    expect(AgentsMd.Content.safeParse(`${fourByte.repeat(16384)}a`).success).toBe(false)
  })

  it("measures the limit after CRLF normalisation", () => {
    expect(AgentsMd.Content.safeParse("\r\n".repeat(32768) + "x".repeat(32767)).success).toBe(true)
  })
})

describe("AgentsMd.Name", () => {
  it("trims and accepts 1 to 128 characters", () => {
    expect(AgentsMd.Name.parse("  Backend team  ")).toBe("Backend team")
    expect(AgentsMd.Name.safeParse("n".repeat(128)).success).toBe(true)
    expect(AgentsMd.Name.safeParse("n".repeat(129)).success).toBe(false)
    expect(AgentsMd.Name.safeParse("   ").success).toBe(false)
  })

  it.each(["tab\tname", "line\nbreak", "nul\u0000", "del\u007f", "c1\u0085"])(
    "rejects control characters in %j",
    (name) => {
      expect(AgentsMd.Name.safeParse(name).success).toBe(false)
    },
  )
})

describe("AgentsMd.TemplateCreate", () => {
  it("applies defaults", () => {
    expect(AgentsMd.TemplateCreate.parse({ name: "Default", content: "# A" })).toEqual({
      name: "Default",
      description: "",
      content: "# A",
      isDefault: false,
    })
  })

  it("rejects unknown fields such as a sha supplied by the client", () => {
    expect(AgentsMd.TemplateCreate.safeParse({ name: "A", content: "b", contentSha256: "0".repeat(64) }).success).toBe(
      false,
    )
    expect(AgentsMd.TemplateCreate.safeParse({ name: "A", content: "b", tenantId: crypto.randomUUID() }).success).toBe(
      false,
    )
  })

  it("rejects an over-long description", () => {
    expect(AgentsMd.TemplateCreate.safeParse({ name: "A", content: "b", description: "d".repeat(513) }).success).toBe(
      false,
    )
  })
})

describe("AgentsMd.TemplateUpdate", () => {
  it("requires at least one field", () => {
    expect(AgentsMd.TemplateUpdate.safeParse({}).success).toBe(false)
    expect(AgentsMd.TemplateUpdate.safeParse({ isDefault: false }).success).toBe(true)
  })
})

describe("AgentsMd.RoleAssignments", () => {
  const role = "00000000-0000-4000-8000-000000000001"
  const template = "00000000-0000-4000-8000-000000000002"

  it("accepts an ordered list and an empty list", () => {
    expect(AgentsMd.RoleAssignments.safeParse({ assignments: [] }).success).toBe(true)
    expect(AgentsMd.RoleAssignments.safeParse({ assignments: [{ roleId: role, templateId: template }] }).success).toBe(
      true,
    )
  })

  it("rejects a role listed twice", () => {
    const entry = { roleId: role, templateId: template }
    expect(AgentsMd.RoleAssignments.safeParse({ assignments: [entry, entry] }).success).toBe(false)
  })

  it("rejects ids that are not UUIDs", () => {
    expect(AgentsMd.RoleAssignments.safeParse({ assignments: [{ roleId: "x", templateId: template }] }).success).toBe(
      false,
    )
  })
})

describe("AgentsMd.Payload", () => {
  it("accepts null and a version 1 payload", () => {
    expect(AgentsMd.Payload.parse(null)).toBeNull()
    const payload = { version: 1 as const, name: "A", sha256: "a".repeat(64), content: "x" }
    expect(AgentsMd.Payload.parse(payload)).toEqual(payload)
  })

  it("rejects an upper-case sha and another version", () => {
    expect(AgentsMd.Payload.safeParse({ version: 1, name: "A", sha256: "A".repeat(64), content: "x" }).success).toBe(
      false,
    )
    expect(AgentsMd.Payload.safeParse({ version: 2, name: "A", sha256: "a".repeat(64), content: "x" }).success).toBe(
      false,
    )
  })
})
