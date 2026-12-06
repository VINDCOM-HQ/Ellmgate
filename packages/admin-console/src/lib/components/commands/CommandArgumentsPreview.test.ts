import { describe, expect, it } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../../test-support/svelte-ssr.ts"

registerSvelteSsr()

const { default: CommandArgumentsPreview } = await import("./CommandArgumentsPreview.svelte")

function body(name: string, template: string): string {
  return render(CommandArgumentsPreview, { props: { name, template } }).body
}

function text(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<[^>]+>/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&")
}

describe("CommandArgumentsPreview", () => {
  it("shows how to run a command that takes the whole line", () => {
    const html = text(body("review", "Review $ARGUMENTS for bugs"))
    expect(html).toContain("/review <text>")
    expect(html).toContain("is replaced with everything typed after /review")
  })

  it("explains numbered placeholders and names the one that takes the rest", () => {
    const html = text(body("deploy", "Deploy $1 to $2"))
    expect(html).toContain("/deploy <arg1> <arg2…>")
    expect(html).toContain("The last one, $2, takes the rest of the line")
  })

  it("says a template without placeholders runs at once and appends extra text", () => {
    const html = text(body("status", "Summarise the session"))
    expect(html).toContain("In the TUI the command runs as soon as it is picked")
    expect(html).toContain("added to the end of the prompt")
  })

  it("previews the prompt and marks shell blocks without running them", () => {
    const html = body("diff", "Diff:\n!`git diff`\nExplain it")
    expect(html).toContain("output of: git diff")
    expect(html).toContain("The preview does not run them")
  })

  it("leaves out the preview until there is a template, and uses a stand-in name", () => {
    const html = text(body("", ""))
    expect(html).toContain("/name")
    expect(html).not.toContain("Try it")
  })
})
