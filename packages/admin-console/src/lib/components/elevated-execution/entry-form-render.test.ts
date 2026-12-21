import { afterAll, describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../../test-support/svelte-ssr.ts"
import { defaultForm, EMPTY_TARGETS } from "./elevated-execution-view"

mock.module("$app/navigation", () => ({ goto: async () => {} }))
registerSvelteSsr()
const { default: EntryForm } = await import("./EntryForm.svelte")
const { default: ScopePicker } = await import("./ScopePicker.svelte")
const noop = () => {}

describe("Elevated execution setup", () => {
  it("keeps the original default and presents the four steps as sections with the approval boundary", () => {
    const html = render(EntryForm, { props: { form: defaultForm(), targets: EMPTY_TARGETS, saving: false, editing: false, onsave: noop } }).body
    for (const label of ["Behavior", "People", "Devices", "Details"]) expect(html).toContain(`>${label}</button>`)
    for (const section of ["entry-mode", "entry-people", "entry-devices", "entry-details"]) expect(html).toContain(`data-section="${section}"`)
    expect(html).toContain("Existing controls, rules, sandbox restrictions and audit still apply")
    expect(html).toContain("A matching Refuse always wins")
    expect(html).toContain("Both the person and device must match")
    expect(html).toContain("Require hardware-backed machine key")
    expect(html).toContain("disabled")
  })
  it("keeps per-call approval and broad-device consequences visible", () => {
    const form = { ...defaultForm(), mode: "approve" as const, peopleKind: "anyone" as const, devicesKind: "any" as const }
    const html = render(EntryForm, { props: { form, targets: EMPTY_TARGETS, saving: false, editing: false, onsave: noop } }).body
    expect(html).toContain("Every local tool call asks for approval")
    expect(html).toContain("Approval is never remembered")
    expect(html).toContain("every enrolled device these people use")
    expect(html).toContain("Unenrolled, revoked or suspected-clone devices never match")
  })
  it("bounds choices without dropping selected unavailable identities", () => {
    const options = Array.from({ length: 20 }, (_, index) => ({ id: `${index}`, label: `Person ${index}` }))
    const html = render(ScopePicker, { props: { label: "People", options, selected: ["unavailable-id"], onchange: noop } }).body
    expect(html).toContain("unavaila (unavailable)")
    expect(html).toContain("Remove unavailable-id")
    expect(html).toContain("14 more. Search to narrow the list")
    expect(html).toContain("Search people")
    expect(html).not.toContain("overflow-y-auto")
  })
})
afterAll(() => mock.restore())
