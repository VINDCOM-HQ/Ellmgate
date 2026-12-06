import { batch, createMemo } from "solid-js"
import { createStore } from "solid-js/store"
import {
  BLANK_DRAFT,
  blankDraft,
  cloneDraft,
  contextItemKey,
  sameDraft,
  type ContextItem,
  type DraftParts,
  type KeyedContextItem,
} from "./draft-model"

type DraftState = {
  prompt: DraftParts
  cursor?: number
  items: KeyedContextItem[]
}

export function createMemoryDraft() {
  const [draft, setDraft] = createStore<DraftState>({ prompt: blankDraft(), cursor: undefined, items: [] })

  const addContext = (item: ContextItem) => {
    const key = contextItemKey(item)
    if (draft.items.some((entry) => entry.key === key)) return
    setDraft("items", (items) => [...items, { key, ...item }])
  }

  const removeContext = (key: string) => {
    setDraft("items", (items) => items.filter((entry) => entry.key !== key))
  }

  const write = (prompt: DraftParts, cursor?: number) => {
    const copy = cloneDraft(prompt)
    batch(() => {
      setDraft("prompt", copy)
      if (cursor !== undefined) setDraft("cursor", cursor)
    })
  }

  const clear = () => {
    batch(() => {
      setDraft("prompt", blankDraft())
      setDraft("cursor", 0)
    })
  }

  return {
    current: createMemo(() => draft.prompt),
    cursor: createMemo(() => draft.cursor),
    dirty: createMemo(() => !sameDraft(draft.prompt, BLANK_DRAFT)),
    items: createMemo(() => draft.items),
    addContext,
    removeContext,
    write,
    clear,
  }
}

export type MemoryDraft = ReturnType<typeof createMemoryDraft>
