import { describe, expect, it } from "bun:test"
import { ControlCase } from "../case/schema"
import { aliasOf, fakeModelId } from "./script"

describe("scripted model ids", () => {
  it("maps every alias to its own fake model id and back", () => {
    for (const alias of ControlCase.ModelAlias.options) expect(aliasOf(fakeModelId(alias))).toBe(alias)
    expect(aliasOf("gpt-other")).toBeNull()
  })

  it("names the thinking model so the gateway treats it as a self-hosted reasoning model and sends reasoning effort", () => {
    expect(fakeModelId("thinking")).toEndWith("-thinking")
    expect(fakeModelId("primary")).not.toContain("-thinking")
    expect(fakeModelId("advisor")).not.toContain("-thinking")
  })
})
