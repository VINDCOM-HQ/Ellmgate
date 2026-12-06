import { describe, expect, it } from "bun:test"
import type { ManagedCommandRow } from "@/api/fetch-managed-commands"
import { expandSlashCommand } from "./slash-command"

const row = (name: string, template: string): ManagedCommandRow => ({
  id: `${name}-id`,
  name,
  template,
  description: null,
  agent: null,
  model: null,
})

const commands = [
  row("review", "Review $ARGUMENTS for bugs."),
  row("deploy", "Deploy $1 to $2."),
  row("summary", "Summarise the session."),
  row("diff", "Explain !`git diff $1` for $ARGUMENTS"),
]

describe("expandSlashCommand", () => {
  it("replaces $ARGUMENTS with everything typed after the name, like the engine", () => {
    expect(expandSlashCommand("/review src/auth.ts", commands).text).toBe("Review src/auth.ts for bugs.")
  })

  it("fills numbered placeholders and gives the last one the rest of the line", () => {
    expect(expandSlashCommand('/deploy "web app" staging eu', commands).text).toBe("Deploy web app to staging eu.")
  })

  it("adds unused arguments to the end and sends a plain template unchanged", () => {
    expect(expandSlashCommand("/summary be brief", commands).text).toBe("Summarise the session.\n\nbe brief")
    expect(expandSlashCommand("/summary", commands).text).toBe("Summarise the session.")
  })

  it("leaves shell blocks as written because the WebUI has no workspace to run them in", () => {
    expect(expandSlashCommand("/diff main", commands).text).toBe("Explain !`git diff $1` for main")
  })

  it("passes through text that is not a known command", () => {
    expect(expandSlashCommand("/unknown thing", commands)).toEqual({ text: "/unknown thing", command: null })
    expect(expandSlashCommand("hello", commands)).toEqual({ text: "hello", command: null })
  })
})
