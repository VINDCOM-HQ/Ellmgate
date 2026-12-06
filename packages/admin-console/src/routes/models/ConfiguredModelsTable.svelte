<script lang="ts">
  import Badge from "#lib/components/Badge.svelte"
  import DataTable from "#lib/components/DataTable.svelte"
  import IntegrationLogo from "#lib/components/IntegrationLogo.svelte"
  import { resolveModelType } from "@vindcom/platform-core/schemas/llm-config"
  import { modelTypeBadgeVariant, modelTypeLabel } from "#lib/model-catalog-utils.ts"
  import { PROVIDER_ACCENTS, pricingSummary, providerAccent, type LlmConfig } from "./models-form-utils"

  let { loading, models, filteredModels, deleteConfirmId = $bindable(), formatRoleNames, handleToggle, startEdit }: { loading: boolean; models: readonly LlmConfig[]; filteredModels: LlmConfig[]; deleteConfirmId: string | null; formatRoleNames: (roleIds: string[]) => string; handleToggle: (model: LlmConfig) => Promise<void>; startEdit: (model: LlmConfig) => void } = $props()
</script>

<DataTable
  {loading}
  empty={filteredModels.length === 0}
  emptyMessage={models.length === 0 ? "No models configured. Add a model with its API key to get started." : "No models match the current filter."}
  columns={9}
>
  {#snippet header()}
    <tr>
      <th>Type</th>
      <th>Provider</th>
      <th>Model</th>
      <th>API Key</th>
      <th>Status</th>
      <th>Pricing (In/Out)</th>
      <th>Allowed Roles</th>
      <th>Options</th>
      <th>Actions</th>
    </tr>
  {/snippet}

  {#each filteredModels as model}
    {@const resolvedType = resolveModelType(model.modelType, model.modelId)}
    {@const pricing = pricingSummary(model.effectivePricing)}
    <tr class="cursor-pointer transition-colors hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)]" onclick={() => startEdit(model)}>
      <td>
        <Badge variant={modelTypeBadgeVariant(resolvedType)}>{modelTypeLabel(resolvedType)}</Badge>
      </td>
      <td class="font-medium text-[var(--ellmgate-text)]">
        <div class="flex items-center gap-2">
          {#if PROVIDER_ACCENTS[model.providerId]}
            <span class="provider-chip h-6 w-6" style="--accent: {providerAccent(model.providerId)}">
              <IntegrationLogo src={`/assets/providers/${model.providerId}.svg`} color="var(--accent)" class="h-3.5 w-3.5" />
            </span>
          {/if}
          <span>{model.providerId}</span>
        </div>
      </td>
      <td class="font-mono text-sm text-[var(--ellmgate-text-secondary)]">{model.modelId}</td>
      <td class="font-mono text-xs text-slate-400">
        {#if model.providerConfig?.hasApiKey}
          <Badge variant="green">Configured</Badge>
        {:else}
          <Badge variant="gray">Not set</Badge>
        {/if}
      </td>
      <td>
        <button
          class="cursor-pointer"
          onclick={(e) => { e.stopPropagation(); handleToggle(model) }}
          title="Click to toggle"
        >
          <Badge variant={model.enabled ? "green" : "gray"}>
            {model.enabled ? "Enabled" : "Disabled"}
          </Badge>
        </button>
      </td>
      <td class="text-sm tabular-nums text-[var(--ellmgate-text-secondary)]">
        <div class="flex items-center gap-2">
          <span>{pricing.text}</span>
          <Badge variant={pricing.label === "override" ? "blue" : "gray"}>{pricing.label}</Badge>
        </div>
      </td>
      <td class="text-[var(--ellmgate-text-secondary)] text-sm max-w-[180px] truncate">
        {formatRoleNames(model.allowedRoleIds)}
      </td>
      <td class="text-sm text-slate-400">
        {#if model.modelOptions && Object.keys(model.modelOptions).length > 0}
          <Badge variant="blue">{Object.keys(model.modelOptions).length}</Badge>
        {:else}
          —
        {/if}
      </td>
      <td>
        <button class="btn-ghost text-red-600 dark:text-red-400 hover:text-red-700" onclick={(e) => { e.stopPropagation(); deleteConfirmId = model.id }}>Delete</button>
      </td>
    </tr>
  {/each}
</DataTable>

<style>
  .provider-chip {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    border-radius: 0.5rem;
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 22%, transparent);
  }
</style>
