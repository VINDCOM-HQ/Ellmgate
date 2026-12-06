import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../../test-support/svelte-ssr.ts"

registerSvelteSsr()
mock.module("#lib/stores/toast.svelte.ts", () => ({ addToast: () => undefined }))
mock.module("#lib/dialogs.svelte.ts", () => ({ confirmDialog: async () => false }))

const { default: DepartmentIdpRulesCard } = await import("./DepartmentIdpRulesCard.svelte")

const departments = [
  { id: "d1000000-0000-4000-8000-000000000001", name: "Engineering", code: "ENG", status: "active" },
  { id: "d1000000-0000-4000-8000-000000000002", name: "Legacy", code: "OLD", status: "archived" },
]

function body(canManage: boolean): string {
  return render(DepartmentIdpRulesCard, { props: { departments, canManage, access: "available" } }).body
}

describe("DepartmentIdpRulesCard", () => {
  it("offers add, enable, priority and delete controls only to manage_departments", () => {
    const manager = body(true)
    expect(manager).toContain("IdP group rules")
    expect(manager).toContain("Add rule")
    expect(manager).toContain("Engineering (ENG)")
    expect(manager).not.toContain("Legacy (OLD)")
    expect(manager).toContain("<th>Actions</th>")

    const viewer = body(false)
    expect(viewer).toContain("IdP group rules")
    expect(viewer).not.toContain("Add rule")
    expect(viewer).not.toContain("<th>Actions</th>")
  })
})
