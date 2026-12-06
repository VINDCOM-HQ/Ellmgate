import { describe, expect, test } from "bun:test"
import { draftFromProject, isImageFile, planProjectSave, readAsDataUrl } from "./submission"

const draft = { name: "  repo  ", color: "mint", iconUrl: "", startup: " bun dev " }

describe("planProjectSave", () => {
  test("clears a name that only repeats the folder name", () => {
    expect(planProjectSave({ id: "p1" }, "repo", draft).name).toBe("")
    expect(planProjectSave({ id: "p1" }, "folder", draft).name).toBe("repo")
  })

  test("sends server projects through the API with raw values", () => {
    expect(planProjectSave({ id: "p1" }, "folder", { ...draft, iconUrl: "" })).toEqual({
      target: "server",
      workspaceId: "p1",
      name: "repo",
      icon: { color: "mint", override: "" },
      commands: { start: "bun dev" },
      localIcon: undefined,
    })
  })

  test("keeps global and unsaved projects local with empty values dropped", () => {
    const expected = {
      target: "local" as const,
      name: "repo",
      icon: { color: "mint", override: undefined },
      commands: { start: undefined },
    }
    expect(planProjectSave({ id: "global" }, "folder", { ...draft, startup: "  " })).toEqual(expected)
    expect(planProjectSave({}, "folder", { ...draft, startup: "" })).toEqual(expected)
  })

  test("passes an uploaded icon through", () => {
    const plan = planProjectSave({ id: "p1" }, "folder", { ...draft, iconUrl: "data:image/png;base64,AA" })
    expect(plan).toMatchObject({ localIcon: "data:image/png;base64,AA" })
  })
})

describe("image helpers", () => {
  test("isImageFile checks the MIME family", () => {
    expect(isImageFile({ type: "image/png" })).toBe(true)
    expect(isImageFile({ type: "text/plain" })).toBe(false)
  })

  test("readAsDataUrl produces a data url", async () => {
    const url = await readAsDataUrl(new Blob(["hi"], { type: "image/png" }))
    expect(url.startsWith("data:image/png")).toBe(true)
  })
})

describe("draftFromProject", () => {
  test("falls back to the folder name, pink and empty fields", () => {
    expect(draftFromProject({}, "repo")).toEqual({ name: "repo", color: "pink", iconUrl: "", startup: "" })
  })

  test("copies the stored name, icon and startup command", () => {
    const project = { name: "App", icon: { color: "mint", override: "data:x" }, commands: { start: "bun dev" } }
    expect(draftFromProject(project, "repo")).toEqual({
      name: "App",
      color: "mint",
      iconUrl: "data:x",
      startup: "bun dev",
    })
  })
})
