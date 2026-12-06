import { describe, expect, it } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../../test-support/svelte-ssr.ts"
import type { RoleRecord } from "#lib/role-form.ts"

registerSvelteSsr()

const { default: RolesTable } = await import("./RolesTable.svelte")
const { default: RolePermissionChecklist } = await import("./RolePermissionChecklist.svelte")

const builtIn: RoleRecord = {
  id: "c1000000-0000-4000-8000-000000000001",
  name: "Global Administrator",
  permissions: { console_access: true, manage_admin_roles: true, manage_users: true },
  applicability: "explicit_subjects",
  assignedUserCount: 1,
  isSystem: true,
}

const custom: RoleRecord = {
  id: "c1000000-0000-4000-8000-000000000002",
  name: "Finance analysts",
  permissions: {},
  applicability: "explicit_subjects",
  assignedUserCount: 2,
  isSystem: false,
}

function rowOf(body: string, name: string): string {
  const row = body.split("<tr").find((chunk) => chunk.includes(name))
  if (!row) throw new Error(`no row for ${name}`)
  return row
}

function checkboxes(body: string): string[] {
  return body.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? []
}

describe("RolesTable", () => {
  it("shows a built-in role's name and permissions as a System role with no delete, and offers delete only on custom roles", () => {
    const body = render(RolesTable, {
      props: {
        roles: [builtIn, custom],
        loading: false,
        canDelete: (role: RoleRecord) => !role.isSystem,
        onOpen: () => undefined,
        onRequestDelete: () => undefined,
      },
    }).body

    const builtInRow = rowOf(body, "Global Administrator")
    expect(builtInRow).toContain(">System<")
    expect(builtInRow).not.toContain("No console permissions")
    expect(builtInRow).not.toContain("Delete role")

    const customRow = rowOf(body, "Finance analysts")
    expect(customRow).toContain(">Custom<")
    expect(customRow).toContain('aria-label="Delete role Finance analysts"')
  })
})

describe("RolesTable for a viewer who may not change a role", () => {
  it("offers no delete on a custom role the viewer may not change", () => {
    const body = render(RolesTable, {
      props: {
        roles: [builtIn, custom],
        loading: false,
        canDelete: () => false,
        onOpen: () => undefined,
        onRequestDelete: () => undefined,
      },
    }).body
    expect(rowOf(body, "Finance analysts")).toContain(">Custom<")
    expect(body).not.toContain("Delete role")
  })
})

describe("RolePermissionChecklist", () => {
  it("renders every permission checkbox disabled for a built-in role and editable for a custom role", () => {
    const flags = { console_access: true, manage_users: true }
    const readOnly = checkboxes(
      render(RolePermissionChecklist, { props: { flags, readOnly: true, onToggle: () => undefined } }).body,
    )
    const editable = checkboxes(
      render(RolePermissionChecklist, { props: { flags, readOnly: false, onToggle: () => undefined } }).body,
    )

    expect(readOnly.length).toBeGreaterThan(0)
    expect(readOnly.every((input) => /\sdisabled(=""|\s|>|\/)/.test(input))).toBe(true)
    expect(readOnly.filter((input) => input.includes("checked")).length).toBe(2)
    expect(editable.length).toBe(readOnly.length)
    expect(editable.some((input) => /\sdisabled(=""|\s|>|\/)/.test(input))).toBe(false)
  })
})
