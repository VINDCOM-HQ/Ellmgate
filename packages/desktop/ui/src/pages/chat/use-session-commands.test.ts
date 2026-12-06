import { describe, expect, test } from "bun:test"
import { pickedFileContext } from "./session-command-helpers"

describe("pickedFileContext", () => {
  test("attaches the whole picked file to the prompt", () => {
    expect(pickedFileContext("src/server.rs")).toEqual({ type: "file", path: "src/server.rs" })
  })
})
