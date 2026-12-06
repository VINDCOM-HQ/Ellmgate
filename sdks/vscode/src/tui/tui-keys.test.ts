import { describe, expect, it } from "bun:test"
import packageJson from "../../package.json"

interface Keybinding {
  command: string
  key: string
  when?: string
  args?: { text?: string }
}

interface Manifest {
  contributes: {
    keybindings: Keybinding[]
    commands: Array<{ command: string }>
    jsonValidation?: unknown
  }
}

const manifest = packageJson as unknown as Manifest

const forwarded = manifest.contributes.keybindings.filter(
  (binding) => binding.command === "workbench.action.terminal.sendSequence",
)

describe("TUI key forwarding", () => {
  it("forwards only the keys VS Code would otherwise take, as the sequences the TUI reads", () => {
    expect(forwarded.map((binding) => [binding.key, binding.args?.text])).toEqual([
      ["ctrl+p", "\u0010"],
      ["shift+enter", "\u001b[13;2u"],
      ["ctrl+j", "\n"],
    ])
  })

  it("forwards them only while the Ellmgate TUI terminal has focus", () => {
    for (const binding of forwarded) {
      expect(binding.when).toBe("terminalFocus && ellmgate.tuiTerminalFocused")
    }
  })
})

describe("extension manifest", () => {
  it("contributes no engine config schema", () => {
    expect(manifest.contributes.jsonValidation).toBeUndefined()
  })

  it("has no command for routes the engine no longer serves", () => {
    const commands = manifest.contributes.commands.map((entry) => entry.command)
    for (const retired of ["ellmgate.mcp.withhold", "ellmgate.mcp.offer", "ellmgate.openSharedSession"]) {
      expect(commands).not.toContain(retired)
    }
  })
})
