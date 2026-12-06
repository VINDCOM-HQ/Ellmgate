import type { ManagedCommandRow } from "@/api/fetch-managed-commands"
import { CommandTemplate } from "@vindcom/platform-core/commands/command-template"

export type SlashExpansion = {
  text: string
  command: ManagedCommandRow | null
}

function expandTemplate(template: string, args: string): string {
  return CommandTemplate.preview(template, args)
    .map((segment) => (segment.kind === "text" ? segment.text : `!\`${segment.command}\``))
    .join("")
}

export function expandSlashCommand(input: string, commands: readonly ManagedCommandRow[]): SlashExpansion {
  const trimmed = input.trimStart()
  if (!trimmed.startsWith("/")) return { text: input, command: null }

  const afterSlash = trimmed.slice(1)
  const match = /^([a-zA-Z0-9_-]+)(?:[\s]+([\s\S]*))?$/.exec(afterSlash)
  if (!match) return { text: input, command: null }

  const name = match[1]!
  const args = (match[2] ?? "").trim()

  const command = commands.find((c) => c.name === name)
  if (!command) return { text: input, command: null }

  return { text: expandTemplate(command.template, args), command }
}
