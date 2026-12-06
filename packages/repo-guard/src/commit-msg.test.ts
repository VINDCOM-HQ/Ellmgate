import { describe, expect, it } from "bun:test"
import { checkCommitMessage, cleanMessage, withSkipTrailer } from "./commit-msg"
import { joinParts, testConfig } from "./testing/helpers"

function problems(message: string): string[] {
  return checkCommitMessage(message, testConfig()).map((found) => found.message)
}

describe("commit messages", () => {
  it("accepts conventional subjects with optional scope and breaking marker", () => {
    expect(problems("feat: add the guard")).toEqual([])
    expect(problems("fix(engine): reject cross-site requests\n\nBody text.")).toEqual([])
    expect(problems("refactor!: drop the old loader")).toEqual([])
  })

  it("accepts merge, revert and fixup subjects", () => {
    expect(problems("Merge branch 'develop' into feat/x")).toEqual([])
    expect(problems('Revert "feat: add the guard"')).toEqual([])
    expect(problems("fixup! feat: add the guard")).toEqual([])
  })

  it("rejects other subjects and overly long ones", () => {
    expect(problems("added stuff")).toHaveLength(1)
    expect(problems("feature: add the guard")).toHaveLength(1)
    expect(problems(`feat: ${"x".repeat(120)}`)).toHaveLength(1)
    expect(problems("# only a comment\n")).toEqual(["the commit message is empty"])
  })

  it("flags personal data in the body but not commit trailers", () => {
    const address = joinParts("jane.citizen", "@", "corp-mail", ".io")
    expect(problems(`feat: x\n\nReported by ${address}`)).toHaveLength(1)
    expect(problems(`feat: x\n\nCo-authored-by: Jane <${address}>`)).toEqual([])
  })

  it("strips git comment lines", () => {
    expect(cleanMessage("feat: x\n# Please enter the commit message\n")).toBe("feat: x")
  })
})

describe("Guard-Skipped trailer", () => {
  it("appends a sorted trailer once", () => {
    const once = withSkipTrailer("feat: x\n", ["pii", "comments-ts"])
    expect(once).toBe("feat: x\n\nGuard-Skipped: comments-ts, pii\n")
    expect(withSkipTrailer(once, ["comments-ts", "pii"])).toBe(once)
  })

  it("joins an existing trailer block", () => {
    const message = "feat: x\n\nBody.\n\nCo-authored-by: A <a@example.com>\n"
    expect(withSkipTrailer(message, ["pii"])).toBe(
      "feat: x\n\nBody.\n\nCo-authored-by: A <a@example.com>\nGuard-Skipped: pii\n",
    )
  })

  it("leaves the message alone when nothing was skipped", () => {
    expect(withSkipTrailer("feat: x\n", [])).toBe("feat: x\n")
  })
})
