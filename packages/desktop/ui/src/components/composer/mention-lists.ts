import { createEffect, createMemo, on, onCleanup } from "solid-js"
import { createSearchableList } from "@ellmgate-ai/ui/primitives/searchable-list"
import { useActions } from "@/context/actions/actions"
import { isFeatured } from "@/context/actions/registry"
import { useFileStore } from "@/context/files/file-store"
import { useConversations } from "@/context/conversation/conversation-store"
import type { AtOption, SlashCommand } from "./slash-popover"
import { CommandTemplate } from "@vindcom/platform-core/commands/command-template"
import { createLatestSearch, MENTION_SEARCH_DELAY_MS } from "./latest-search"

const GROUP_RANK: Record<string, number> = { agent: 0, recent: 1 }
const OTHER_GROUP_RANK = 2

export const mentionKey = (option: AtOption | undefined) => {
  if (!option) return ""
  return option.type === "agent" ? `agent:${option.name}` : `file:${option.path}`
}

export const mentionGroup = (option: AtOption) => {
  if (option.type === "agent") return "agent"
  return option.recent ? "recent" : "file"
}

const groupRank = (category: string) => GROUP_RANK[category] ?? OTHER_GROUP_RANK

type MentionListsInput = {
  recentPaths: () => string[]
  onMention: (option: AtOption | undefined) => void
  onCommand: (command: SlashCommand | undefined) => void
}

type MentionLists = {
  mentions: ReturnType<typeof createSearchableList<AtOption>>
  commands: ReturnType<typeof createSearchableList<SlashCommand>>
  activeMention: () => AtOption | undefined
  activeCommand: () => SlashCommand | undefined
}

export function createMentionLists(input: MentionListsInput): MentionLists {
  const chats = useConversations()
  const files = useFileStore()
  const actions = useActions()

  const subagents = createMemo(() =>
    chats.data.agent.flatMap((agent): AtOption[] =>
      agent.hidden || agent.mode === "primary" ? [] : [{ type: "agent", name: agent.name, display: agent.name }],
    ),
  )

  const pathSearch = createLatestSearch<string>({
    delayMs: MENTION_SEARCH_DELAY_MS,
    search: (query, signal) => files.searchFilesAndDirectories(query, signal),
  })
  onCleanup(pathSearch.cancel)

  const mentionCandidates = async (query: string): Promise<AtOption[]> => {
    const found = (await pathSearch.run(query)) ?? []
    const recent = input.recentPaths()
    const pinned = new Set(recent)
    const recentOptions = recent.map((path): AtOption => ({ type: "file", path, display: path, recent: true }))
    const searchOptions = found
      .filter((path) => !pinned.has(path))
      .map((path): AtOption => ({ type: "file", path, display: path }))
    return [...subagents(), ...recentOptions, ...searchOptions]
  }

  const mentions = createSearchableList<AtOption>({
    items: mentionCandidates,
    keyOf: mentionKey,
    matchOn: ["display"],
    groupOf: mentionGroup,
    orderGroups: (left, right) => groupRank(left.heading) - groupRank(right.heading),
    onChoose: input.onMention,
  })

  const slashCommands = createMemo<SlashCommand[]>(() => {
    const custom = chats.data.command.map(
      (entry): SlashCommand => ({
        id: `custom:${entry.name}`,
        trigger: entry.name,
        title: entry.name,
        description: entry.description,
        usage: CommandTemplate.hintUsage(entry.hints) || undefined,
        type: "custom",
        source: entry.source,
      }),
    )
    const builtin = actions.options.flatMap((option): SlashCommand[] => {
      const { id, slash, title, description, keybind } = option
      const offered = !option.disabled && !!slash && !isFeatured(id)
      return offered ? [{ id, trigger: slash, title, description, keybind, type: "builtin" }] : []
    })
    return custom.concat(builtin)
  })

  const commands = createSearchableList<SlashCommand>({
    items: slashCommands,
    keyOf: (entry) => entry?.id,
    matchOn: ["trigger", "title", "description"],
    onChoose: input.onCommand,
  })

  createEffect(
    on(
      () => chats.data.command,
      () => commands.reload(),
      { defer: true },
    ),
  )

  const activeMention = () => {
    const list = mentions.entries()
    return list.find((entry) => mentionKey(entry) === mentions.highlighted()) ?? list[0]
  }

  const activeCommand = () => {
    const list = commands.entries()
    return list.find((entry) => entry.id === commands.highlighted()) ?? list[0]
  }

  return { mentions, commands, activeMention, activeCommand }
}
