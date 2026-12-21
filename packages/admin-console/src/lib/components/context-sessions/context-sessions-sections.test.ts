import { describe, expect, it } from "bun:test"
import { INITIAL_FORM, formErrors } from "./context-sessions-form.ts"
import { INITIAL_WORKSPACE_MEMORY_FORM } from "./workspace-memory-form.ts"
import {
  CONTEXT_SECTIONS,
  SAVE_GROUP_NOTE,
  invalidContextSections,
  isSaveGroupDirty,
  saveBlockedMessage,
  sectionById,
  unsavedSections,
  workspaceMemoryChanged,
} from "./context-sessions-sections.ts"

describe("context and sessions sections", () => {
  it("lists compaction, session lifecycle and workspace memory in that order", () => {
    expect(CONTEXT_SECTIONS.map((section) => section.id)).toEqual(["compaction", "lifecycle", "workspace-memory"])
  })

  it("saves compaction and session lifecycle together and workspace memory on its own", () => {
    expect(CONTEXT_SECTIONS.map((section) => section.saveGroup)).toEqual(["context", "context", "workspace-memory"])
    expect(SAVE_GROUP_NOTE.context).toContain("compaction and session lifecycle")
    expect(SAVE_GROUP_NOTE["workspace-memory"]).toContain("workspace memory only")
  })

  it("finds a section by id", () => {
    expect(sectionById("lifecycle").label).toBe("Session lifecycle")
  })
})

describe("unsavedSections", () => {
  const clean = { saved: INITIAL_FORM, current: INITIAL_FORM }

  it("reports nothing when the forms match what was saved", () => {
    expect(unsavedSections(clean, false)).toEqual({ compaction: false, lifecycle: false, "workspace-memory": false })
  })

  it("marks only the section whose field changed", () => {
    const threshold = unsavedSections({ saved: INITIAL_FORM, current: { ...INITIAL_FORM, thresholdInput: "70" } }, false)
    expect(threshold).toEqual({ compaction: true, lifecycle: false, "workspace-memory": false })
    const retention = unsavedSections({ saved: INITIAL_FORM, current: { ...INITIAL_FORM, gatewayRetentionInput: "30" } }, false)
    expect(retention).toEqual({ compaction: false, lifecycle: true, "workspace-memory": false })
  })

  it("marks workspace memory from its own dirty flag", () => {
    expect(unsavedSections(clean, true)["workspace-memory"]).toBe(true)
  })

  it("treats a save group as dirty when any of its sections is", () => {
    const lifecycleOnly = unsavedSections({ saved: INITIAL_FORM, current: { ...INITIAL_FORM, localRetentionInput: "30" } }, false)
    expect(isSaveGroupDirty(lifecycleOnly, "context")).toBe(true)
    expect(isSaveGroupDirty(lifecycleOnly, "workspace-memory")).toBe(false)
  })
})

describe("workspaceMemoryChanged", () => {
  it("compares every workspace memory field", () => {
    expect(workspaceMemoryChanged(INITIAL_WORKSPACE_MEMORY_FORM, INITIAL_WORKSPACE_MEMORY_FORM)).toBe(false)
    expect(workspaceMemoryChanged(INITIAL_WORKSPACE_MEMORY_FORM, { ...INITIAL_WORKSPACE_MEMORY_FORM, enabled: true })).toBe(true)
    expect(workspaceMemoryChanged(INITIAL_WORKSPACE_MEMORY_FORM, { ...INITIAL_WORKSPACE_MEMORY_FORM, hallsInput: "personal" })).toBe(true)
  })
})

describe("save blocked by a hidden section", () => {
  it("names the section holding an invalid setting", () => {
    const invalid = invalidContextSections(formErrors({ ...INITIAL_FORM, thresholdInput: "40" }))
    expect(invalid).toEqual(["compaction"])
    expect(saveBlockedMessage(invalid)).toBe("Fix the setting marked in Compaction before saving.")
  })

  it("names both sections when both hold an invalid setting", () => {
    const invalid = invalidContextSections(formErrors({ ...INITIAL_FORM, thresholdInput: "40", gatewayRetentionInput: "0" }))
    expect(invalid).toEqual(["compaction", "lifecycle"])
    expect(saveBlockedMessage(invalid)).toBe("Fix the setting marked in Compaction and Session lifecycle before saving.")
  })

  it("says nothing while the form is valid", () => {
    expect(invalidContextSections(formErrors(INITIAL_FORM))).toEqual([])
    expect(saveBlockedMessage([])).toBeNull()
  })
})
