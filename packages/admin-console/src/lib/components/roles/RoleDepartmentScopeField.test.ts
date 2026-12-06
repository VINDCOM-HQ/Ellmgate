import { describe, expect, it } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../../test-support/svelte-ssr.ts"

registerSvelteSsr()

const { default: RoleDepartmentScopeField } = await import("./RoleDepartmentScopeField.svelte")

const FINANCE = { id: "22222222-0000-4000-8000-000000000002", name: "Finance", code: "FIN" }

function body(departmentScopeId: string, failed = false): string {
  return render(RoleDepartmentScopeField, {
    props: { departmentScopeId, departments: [FINANCE], loading: false, failed, onchange: () => undefined },
  }).body
}

describe("RoleDepartmentScopeField", () => {
  it("offers no scope and every department by name and code", () => {
    const html = body("")
    expect(html).toContain("No department scope")
    expect(html).toContain("Finance (FIN)")
    expect(html).toContain(`value="${FINANCE.id}"`)
  })

  it("keeps a stored scope that is no longer listed visible instead of silently dropping it", () => {
    const html = body("33333333-0000-4000-8000-000000000003")
    expect(html).toContain("Unknown or archived department")
  })

  it("locks the picker on a built-in role", () => {
    const html = render(RoleDepartmentScopeField, {
      props: { departmentScopeId: "", departments: [FINANCE], loading: false, failed: false, readOnly: true, onchange: () => undefined },
    }).body
    expect(html).toMatch(/<select[^>]*disabled/)
    expect(body("")).not.toMatch(/<select[^>]*disabled/)
  })

  it("says when the departments could not be loaded", () => {
    expect(body("", true)).toContain("Departments could not be loaded.")
  })
})
