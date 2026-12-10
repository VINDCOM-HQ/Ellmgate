<script lang="ts">
  import { Sparkles } from "@lucide/svelte"
  import { contextUsagePercent, formatContextUsageLabel } from "./assistant-context-usage"
  import { modelSelectionKey, type AssistantModelOption } from "./assistant-composer-types"

  let {
    models = [],
    selectedKey = $bindable(""),
    promptTokens = 0,
    disabled = false,
    showContextWarning = false,
    compacting = false,
    summarizeDisabled = false,
    onSummarize,
  }: {
    models?: AssistantModelOption[]
    selectedKey?: string
    promptTokens?: number
    disabled?: boolean
    showContextWarning?: boolean
    compacting?: boolean
    summarizeDisabled?: boolean
    onSummarize?: () => void
  } = $props()

  const selectedModel = $derived(models.find((model) => modelKey(model) === selectedKey) ?? models[0] ?? null)
  const usagePercent = $derived(
    selectedModel ? contextUsagePercent(promptTokens, selectedModel.contextLimit) : null,
  )
  const usageLabel = $derived(
    !selectedModel
      ? "—"
      : promptTokens <= 0
        ? "Context not measured yet"
        : formatContextUsageLabel(promptTokens, selectedModel.contextLimit),
  )
  const modelSelectDisabled = $derived(disabled || models.length <= 1)

  function modelKey(model: AssistantModelOption): string {
    return modelSelectionKey(model.providerId, model.modelId)
  }

  function handleModelChange(event: Event): void {
    const target = event.currentTarget as HTMLSelectElement
    selectedKey = target.value
  }
</script>

<div class="console-assistant-composer-bar">
  <label class="console-assistant-model-pill console-assistant-model-pill--composer">
    <Sparkles class="console-assistant-model-icon" />
    <span class="console-assistant-model-pill-inner">
      <select
        class="console-assistant-model-select"
        value={selectedKey}
        disabled={modelSelectDisabled}
        onchange={handleModelChange}
        aria-label="Model"
      >
        {#each models as model (modelKey(model))}
          <option value={modelKey(model)}>{model.label}</option>
        {/each}
      </select>
    </span>
  </label>

  <div
    class="console-assistant-context-usage"
    class:console-assistant-context-usage--warning={showContextWarning}
    title={selectedModel
      ? `${promptTokens.toLocaleString()} prompt tokens of ${selectedModel.contextLimit.toLocaleString()} context window`
      : "Context window usage"}
  >
    <svg class="console-assistant-context-ring" viewBox="0 0 20 20" aria-hidden="true">
      <circle class="console-assistant-context-ring-track" cx="10" cy="10" r="8" />
      <circle
        class="console-assistant-context-ring-progress"
        class:console-assistant-context-ring-progress--warning={showContextWarning}
        cx="10"
        cy="10"
        r="8"
        stroke-dasharray="50.27"
        stroke-dashoffset={50.27 - (50.27 * (usagePercent ?? 0)) / 100}
      />
    </svg>
    <span class="console-assistant-context-label">{usageLabel}</span>
  </div>

  {#if onSummarize}
    <button
      type="button"
      class="console-assistant-summarize-btn"
      disabled={disabled || compacting || summarizeDisabled}
      aria-label="Shorten chat"
      title="Shorten this chat so it fits the model"
      onclick={() => {
        onSummarize()
      }}
    >
      {compacting ? "Shortening…" : "Shorten chat"}
    </button>
  {/if}
</div>
