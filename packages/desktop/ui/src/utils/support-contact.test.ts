import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { SUPPORT_FEEDBACK_URL } from "./support-contact"

const PAGES = path.resolve(import.meta.dir, "../pages")

describe("support contact", () => {
  test("feedback goes to the support mailbox", () => {
    expect(SUPPORT_FEEDBACK_URL).toBe("mailto:support@vindcom.com.au")
  })

  test("the shell and the crash screen send feedback to support, not a web page", () => {
    for (const file of ["shell.tsx", "crash-screen.tsx"]) {
      const source = readFileSync(path.join(PAGES, file), "utf8")
      expect(source).toContain("SUPPORT_FEEDBACK_URL")
      expect(source).not.toContain("ellmgate.ai")
    }
  })
})
