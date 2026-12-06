import { describe, expect, it } from "bun:test"
import {
  byteCounter,
  describeSource,
  EMPTY_TEMPLATE_FORM,
  moveRow,
  removeRow,
  roleAssignmentsBody,
  sameRoleOrder,
  templateFormErrors,
  templateRequestBody,
} from "./agents-md-form"

const ROLE_A = { roleId: "a", roleName: "A", templateId: "t1" }
const ROLE_B = { roleId: "b", roleName: "B", templateId: "t2" }
const ROLE_C = { roleId: "c", roleName: "C", templateId: "t1" }

describe("byteCounter", () => {
  it("counts UTF-8 bytes after CRLF normalisation", () => {
    expect(byteCounter("a\r\nb").bytes).toBe(3)
    expect(byteCounter("\u{1F600}").bytes).toBe(4)
  })

  it("flags content over 64 KiB", () => {
    expect(byteCounter("a".repeat(65536)).over).toBe(false)
    expect(byteCounter("a".repeat(65537)).over).toBe(true)
  })
})

describe("templateFormErrors", () => {
  it("requires a name and content", () => {
    expect(templateFormErrors(EMPTY_TEMPLATE_FORM).length).toBeGreaterThan(0)
    expect(templateFormErrors({ ...EMPTY_TEMPLATE_FORM, name: "Team", content: "# Rules" })).toEqual([])
  })

  it("rejects NUL characters", () => {
    expect(templateFormErrors({ ...EMPTY_TEMPLATE_FORM, name: "Team", content: "a\u0000" }).length).toBe(1)
  })
})

describe("templateRequestBody", () => {
  it("trims the name and description but keeps content as typed", () => {
    expect(
      templateRequestBody({ id: null, name: " Team ", description: " d ", content: " # x ", isDefault: true }),
    ).toEqual({ name: "Team", description: "d", content: " # x ", isDefault: true })
  })
})

describe("role ordering", () => {
  it("moves rows without mutating the input", () => {
    const rows = [ROLE_A, ROLE_B, ROLE_C]
    expect(moveRow(rows, 0, 1)).toEqual([ROLE_B, ROLE_A, ROLE_C])
    expect(moveRow(rows, 2, -1)).toEqual([ROLE_A, ROLE_C, ROLE_B])
    expect(rows).toEqual([ROLE_A, ROLE_B, ROLE_C])
  })

  it("ignores moves past either end", () => {
    expect(moveRow([ROLE_A, ROLE_B], 0, -1)).toEqual([ROLE_A, ROLE_B])
    expect(moveRow([ROLE_A, ROLE_B], 1, 1)).toEqual([ROLE_A, ROLE_B])
  })

  it("removes a row and builds the ordered request body", () => {
    expect(removeRow([ROLE_A, ROLE_B], 0)).toEqual([ROLE_B])
    expect(roleAssignmentsBody([ROLE_B, ROLE_A])).toEqual({
      assignments: [
        { roleId: "b", templateId: "t2" },
        { roleId: "a", templateId: "t1" },
      ],
    })
  })

  it("detects unsaved order changes", () => {
    expect(sameRoleOrder([ROLE_A, ROLE_B], [ROLE_A, ROLE_B])).toBe(true)
    expect(sameRoleOrder([ROLE_A, ROLE_B], [ROLE_B, ROLE_A])).toBe(false)
    expect(sameRoleOrder([ROLE_A], [{ ...ROLE_A, templateId: "t2" }])).toBe(false)
  })
})

describe("describeSource", () => {
  it("explains where the effective template came from", () => {
    expect(describeSource("user")).toBe("Assigned directly to this user")
    expect(describeSource("role", "Backend")).toBe("Assigned to the role Backend")
    expect(describeSource("default")).toBe("Organisation default")
  })
})
