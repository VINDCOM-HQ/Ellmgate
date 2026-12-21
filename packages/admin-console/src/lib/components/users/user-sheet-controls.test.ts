import { afterAll, describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../../test-support/svelte-ssr.ts"

registerSvelteSsr()

mock.module("$app/state", () => ({ page: { data: {}, url: new URL("https://console.example.test/users/new") } }))
mock.module("$app/navigation", () => ({ beforeNavigate: () => {}, goto: async () => {} }))
mock.module("#lib/stores/toast.svelte.ts", () => ({ addToast: () => {} }))
const { default: UserCreate } = await import("../../../routes/users/UserCreate.svelte")
const { default: UserDepartmentField } = await import("./UserDepartmentField.svelte")

const FINANCE_ID = "d1000000-0000-4000-8000-000000000002"

const departments = [
  { id: "d1000000-0000-4000-8000-000000000001", name: "Engineering", code: "ENG", costCentre: "CC-1" },
  { id: FINANCE_ID, name: "Finance", code: "FIN", costCentre: "CC-2" },
]

function departmentField(canManage: boolean): string {
  return render(UserDepartmentField, {
    props: {
      departments,
      memberships: [],
      primaryDepartment: { id: FINANCE_ID, name: "Finance", code: "FIN" },
      selectedDepartmentId: FINANCE_ID,
      saving: false,
      canManage,
      onSave: () => undefined,
    },
  }).body
}

describe("UserCreate", () => {
  it("asks for an email and a temporary password of 12 to 128 characters", () => {
    const body = render(UserCreate).body
    expect(body).toContain('>Back</a>')
    expect(body).not.toContain('role="dialog"')
    expect(body).toMatch(/<input[^>]*type="email"[^>]*required/)
    expect(body).toMatch(/<input[^>]*type="password"[^>]*minlength="12"/)
    expect(body).toContain("12 to 128 characters")
    expect(body).toContain("Create user")
  })
})

describe("UserDepartmentField", () => {
  it("offers the primary department picker only to manage_departments and shows the current department read-only otherwise", () => {
    const manager = departmentField(true)
    expect(manager).toContain("<select")
    expect(manager).toContain("Engineering (ENG)")
    expect(manager).toContain("Assign Primary Department")

    const reader = departmentField(false)
    expect(reader).toContain("Primary Department")
    expect(reader).toContain("Finance (FIN)")
    expect(reader).not.toContain("<select")
    expect(reader).not.toContain("Assign Primary Department")
    expect(reader).not.toContain("Engineering (ENG)")
  })
})

afterAll(() => mock.restore())
