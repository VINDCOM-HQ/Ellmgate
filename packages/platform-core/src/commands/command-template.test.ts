import { describe, expect, it } from "bun:test"
import { CommandTemplate } from "./command-template"
import fixtures from "./command-template-fixtures.json"

describe("CommandTemplate matches the engine fixtures", () => {
  for (const item of fixtures.parse) {
    it(`parses ${JSON.stringify(item.arguments)}`, () => {
      expect(CommandTemplate.parseArgs(item.arguments)).toEqual(item.args)
    })
  }

  for (const item of fixtures.substitute) {
    it(`substitutes: ${item.name}`, () => {
      expect(CommandTemplate.substitute(item.template, item.arguments)).toBe(item.expected)
    })
  }
})

describe("CommandTemplate.placeholders", () => {
  it("lists numbered placeholders in numeric order and notes $ARGUMENTS", () => {
    expect(CommandTemplate.placeholders("$10 $2 $1 $2 $ARGUMENTS")).toEqual({ arguments: true, positions: [1, 2, 10] })
  })

  it("says whether a template takes arguments", () => {
    expect(CommandTemplate.takesArguments("Review $ARGUMENTS")).toBe(true)
    expect(CommandTemplate.takesArguments("Deploy $1")).toBe(true)
    expect(CommandTemplate.takesArguments("Summarise the session")).toBe(false)
  })
})

describe("CommandTemplate.preview", () => {
  it("shows shell blocks as commands to run instead of running them", () => {
    expect(CommandTemplate.preview("Diff:\n!`git diff $1`\nReview $ARGUMENTS", "main")).toEqual([
      { kind: "text", text: "Diff:\n" },
      { kind: "shell", command: "git diff $1" },
      { kind: "text", text: "\nReview main" },
    ])
  })

  it("counts placeholders inside shell blocks as used, like the engine", () => {
    expect(CommandTemplate.preview("!`echo $ARGUMENTS`", "x")).toEqual([{ kind: "shell", command: "echo $ARGUMENTS" }])
  })

  it("appends unused arguments after the last block", () => {
    expect(CommandTemplate.preview("Status: !`git status`", "be brief")).toEqual([
      { kind: "text", text: "Status: " },
      { kind: "shell", command: "git status" },
      { kind: "text", text: "\n\nbe brief" },
    ])
  })
})

describe("CommandTemplate.usage", () => {
  it("shows how a user runs the command", () => {
    expect(CommandTemplate.usage("review", "Review $ARGUMENTS")).toBe("/review <text>")
    expect(CommandTemplate.usage("deploy", "Deploy $1 to $2")).toBe("/deploy <arg1> <arg2…>")
    expect(CommandTemplate.usage("pick", "Use $2 only")).toBe("/pick <arg1> <arg2…>")
    expect(CommandTemplate.usage("status", "Summarise the session")).toBe("/status")
  })

  it("gives the arguments part on its own for a command list", () => {
    expect(CommandTemplate.argumentUsage("Review $ARGUMENTS")).toBe("<text>")
    expect(CommandTemplate.argumentUsage("Deploy $1 to $2")).toBe("<arg1> <arg2…>")
    expect(CommandTemplate.argumentUsage("$0 only")).toBe("")
    expect(CommandTemplate.argumentUsage("Plain")).toBe("")
  })

  it("reads the engine's hints the same way as a template", () => {
    expect(CommandTemplate.hintUsage(["$1", "$2", "$ARGUMENTS"])).toBe("<arg1> <arg2…>")
    expect(CommandTemplate.hintUsage(["$ARGUMENTS"])).toBe("<text>")
    expect(CommandTemplate.hintUsage([])).toBe("")
  })

  it("keeps the usage short for high or huge placeholder numbers", () => {
    expect(CommandTemplate.argumentUsage("$9")).toBe("<arg1> <arg2> <arg3> <arg4> <arg5> <arg6> <arg7> <arg8> <arg9…>")
    expect(CommandTemplate.argumentUsage("$12")).toBe("<arg1> … <arg12…>")
    expect(CommandTemplate.argumentUsage("$4000000000")).toBe("<arg1> … <arg4000000000…>")
    expect(CommandTemplate.argumentUsage("x $99999999999999999999")).toBe("")
  })
})
