import { describe, expect, it } from "bun:test"
import { restoreConfigured, runBootRestore } from "./dr-restore-boot"

describe("startup disaster recovery hook", () => {
  it("is off unless DR_RESTORE_FILE names a file", () => {
    expect(restoreConfigured({})).toBe(false)
    expect(restoreConfigured({ DR_RESTORE_FILE: "   " })).toBe(false)
    expect(restoreConfigured({ DR_RESTORE_FILE: "/run/secrets/ellmgate-restore.json" })).toBe(true)
  })

  it("never loads the console when no restore is configured", async () => {
    expect(await runBootRestore({})).toBe("disabled")
  })
})
