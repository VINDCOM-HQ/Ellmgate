import { For, Show, type Component } from "solid-js"
import type { SmartSuggestion } from "@/utils/smart-suggestions"

type SuggestionChipsProps = {
  visible: boolean
  suggestions: SmartSuggestion[]
  onPick: (suggestion: SmartSuggestion) => void
}

export const SuggestionChips: Component<SuggestionChipsProps> = (props) => (
  <Show when={props.visible && props.suggestions.length > 0}>
    <div class="flex flex-wrap items-center gap-1.5 px-3 pt-1.5">
      <For each={props.suggestions}>
        {(suggestion) => (
          <button
            type="button"
            class="type-label-sm rounded-full border border-border/40 bg-inset px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-hover"
            onClick={() => props.onPick(suggestion)}
          >
            {suggestion.title}
          </button>
        )}
      </For>
    </div>
  </Show>
)
