import { batch } from "solid-js"
import { createStore } from "solid-js/store"
import type { DraftParts } from "@/context/composer/draft-model"
import { StoreScope, createStoredState } from "@/utils/stored-state"
import { navigatePromptHistory, prependHistoryEntry } from "./history"

type ComposerMode = "normal" | "shell"

type HistoryEntries = { entries: DraftParts[] }

const openHistory = (key: string) =>
  createStoredState(StoreScope.app(key), createStore<HistoryEntries>({ entries: [] }))

export function createHistoryStore() {
  const [prompts, setPrompts] = openHistory("prompt-history")
  const [commands, setCommands] = openHistory("prompt-history-shell")
  const [walk, setWalk] = createStore({ index: -1, saved: null as DraftParts | null, applying: false })

  const bucket = (mode: ComposerMode) =>
    mode === "shell" ? ([commands, setCommands] as const) : ([prompts, setPrompts] as const)

  const record = (prompt: DraftParts, mode: ComposerMode) => {
    const [store, setStore] = bucket(mode)
    const next = prependHistoryEntry(store.entries, prompt)
    if (next !== store.entries) setStore("entries", next)
  }

  const reset = () => {
    batch(() => {
      setWalk("index", -1)
      setWalk("saved", null)
    })
  }

  const leaveIfTyping = () => {
    if (walk.index >= 0 && !walk.applying) reset()
  }

  const step = (direction: "up" | "down", mode: ComposerMode, current: DraftParts) => {
    const result = navigatePromptHistory({
      direction,
      entries: bucket(mode)[0].entries,
      historyIndex: walk.index,
      currentPrompt: current,
      savedPrompt: walk.saved,
    })
    if (!result.handled) return undefined
    batch(() => {
      setWalk("index", result.historyIndex)
      setWalk("saved", result.savedPrompt)
    })
    return { prompt: result.prompt, cursor: result.cursor }
  }

  return {
    browsing: () => walk.index >= 0,
    setApplying: (value: boolean) => setWalk("applying", value),
    record,
    reset,
    leaveIfTyping,
    step,
  }
}
