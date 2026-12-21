import { createMemo, createRoot, onCleanup } from "solid-js"
import { useParams } from "@solidjs/router"
import { defineScopedContext } from "@ellmgate-ai/ui/providers/scoped-context"
import type { ContextItem, DraftParts } from "@/context/composer/draft-model"
import { createSessionCache } from "@/context/composer/draft-cache"
import { createMemoryDraft, type MemoryDraft } from "@/context/composer/memory-draft"

export {
  BLANK_DRAFT,
  sameDraft,
  type AgentPart,
  type ContentPart,
  type ContextItem,
  type FileAttachmentPart,
  type FileContextItem,
  type ImageAttachmentPart,
  type MediaAttachmentPart,
  type DraftParts,
  type TextPart,
} from "@/context/composer/draft-model"

const CACHED_SESSION_LIMIT = 20
const WORKSPACE_SLOT = "__workspace__"

export const { use: useComposerDraft, Provider: ComposerDraftProvider } = defineScopedContext({
  label: "ComposerDraft",
  holdUntilReady: false,
  build: () => {
    const params = useParams()
    const drafts = createSessionCache<MemoryDraft>(CACHED_SESSION_LIMIT)
    onCleanup(drafts.clear)

    const draftFor = (dir: string, id: string | undefined) =>
      drafts.obtain(`${dir}:${id ?? WORKSPACE_SLOT}`, () =>
        createRoot((dispose) => ({ value: createMemoryDraft(), dispose })),
      )

    const active = createMemo(() => draftFor(params.dir!, params.id))

    return {
      capture: active,
      forSession: draftFor,
      current: () => active().current(),
      cursor: () => active().cursor(),
      dirty: () => active().dirty(),
      context: {
        items: () => active().items(),
        add: (item: ContextItem) => active().addContext(item),
        remove: (key: string) => active().removeContext(key),
      },
      set: (prompt: DraftParts, cursorPosition?: number) => active().write(prompt, cursorPosition),
      reset: () => active().clear(),
    }
  },
})
