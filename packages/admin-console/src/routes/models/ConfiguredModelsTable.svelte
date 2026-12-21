<script lang="ts">
  import Badge from "#lib/components/Badge.svelte"
  import PausedBadge from "#lib/components/edition/PausedBadge.svelte"
  import DataTable from "#lib/components/DataTable.svelte"
  import IntegrationLogo from "#lib/components/IntegrationLogo.svelte"
  import { Pencil, Trash2, Power } from "@lucide/svelte"
  import { resolveModelType } from "@vindcom/platform-core/schemas/llm-config"
  import { modelTypeBadgeVariant, modelTypeLabel } from "#lib/model-catalog-utils.ts"
  import { SUPPORTED_PROVIDERS, pricingSummary, providerAccent, providerIconUrl, providerInitial, type LlmConfig } from "./models-form-utils"

  let { loading, models, filteredModels, deleteConfirmId = $bindable(), formatRoleNames, handleToggle, canManage, pendingModelId, pausedIds = new Set<string>(), pausedLimit = null }: { loading: boolean; models: readonly LlmConfig[]; filteredModels: LlmConfig[]; deleteConfirmId: string | null; formatRoleNames: (roleIds: string[]) => string; handleToggle: (model: LlmConfig) => Promise<void>; canManage: boolean; pendingModelId: string | null; pausedIds?: ReadonlySet<string>; pausedLimit?: number | null } = $props()
</script>

<DataTable
  {loading}
  empty={filteredModels.length === 0}
  emptyMessage={models.length === 0 ? "No models configured. Add a model to connect a provider and grant access." : "No models match the current filters."}
  columns={5}
>
  {#snippet header()}
    <tr>
      <th>Model & provider</th>
      <th>Status</th>
      <th>Access</th>
      <th>USD / 1M tokens</th>
      <th class="text-right">Actions</th>
    </tr>
  {/snippet}

  {#each filteredModels as model (model.id)}
    {@const resolvedType = resolveModelType(model.modelType, model.modelId)}
    {@const pricing = pricingSummary(model.effectivePricing)}
    {@const provider = SUPPORTED_PROVIDERS.find((entry) => entry.id === model.providerId)?.label ?? model.providerId}
    {@const iconUrl = providerIconUrl(model.providerId)}
    <tr>
      <td class="py-5">
        <div class="flex items-start gap-3">
          <span class="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--muted)]" style={`color: ${providerAccent(model.providerId)}`}>
            {#if iconUrl}
              <IntegrationLogo src={iconUrl} color="currentColor" class="h-5 w-5" />
            {:else}
              <span class="font-mono text-sm font-semibold" aria-hidden="true">{providerInitial(model.providerId)}</span>
            {/if}
          </span>
          <div class="min-w-0 space-y-2">
            {#if canManage}<a class="break-all font-mono text-sm font-semibold underline-offset-4 hover:underline" href={`/models/${encodeURIComponent(model.id)}`}>{model.modelId}</a>
            {:else}<span class="break-all font-mono text-sm font-semibold">{model.modelId}</span>{/if}
            <div class="flex flex-wrap items-center gap-2 text-xs text-[var(--muted-foreground)]"><span>{provider}</span><Badge variant={modelTypeBadgeVariant(resolvedType)}>{modelTypeLabel(resolvedType)}</Badge></div>
          </div>
        </div>
      </td>
      <td class="py-5">
        <Badge variant={model.enabled ? "green" : "gray"}>{model.enabled ? "Enabled" : "Disabled"}</Badge>
        {#if pausedLimit !== null && pausedIds.has(model.id)}<div class="mt-2"><PausedBadge resource="models" limit={pausedLimit} /></div>{/if}
        <p class="mt-2 text-xs text-[var(--muted-foreground)]">{model.providerConfig?.hasApiKey ? "API key configured" : "No stored API key"}</p>
      </td>
      <td class="max-w-64 py-5">
        <p class="whitespace-normal text-sm">{formatRoleNames(model.allowedRoleIds)}</p>
        {#if model.modelOptions && Object.keys(model.modelOptions).length > 0}
          <p class="mt-2 text-xs text-[var(--muted-foreground)]">{Object.keys(model.modelOptions).length} configured options</p>
        {/if}
      </td>
      <td class="py-5">
        <p class="whitespace-nowrap text-sm tabular-nums">{pricing.text}</p>
        <p class="mt-2 text-xs text-[var(--muted-foreground)]">Input / output · {pricing.label}</p>
      </td>
      <td class="py-5">
        {#if canManage}
          <div class="flex justify-end gap-2">
            <a class="icon-btn" href={`/models/${encodeURIComponent(model.id)}`} aria-label={`Edit ${model.modelId}`} title="Edit model"><Pencil size={16} /></a>
            <button type="button" class="icon-btn" disabled={pendingModelId !== null} aria-label={`${model.enabled ? "Disable" : "Enable"} ${model.modelId}`} title={model.enabled ? "Disable model" : "Enable model"} onclick={() => handleToggle(model)}><Power size={16} /></button>
            <span class="mx-1 h-8 w-px bg-[var(--border)]" aria-hidden="true"></span>
            <button type="button" class="icon-btn icon-btn-destructive" aria-label={`Delete ${model.modelId}`} title="Delete model" onclick={() => { deleteConfirmId = model.id }}><Trash2 size={16} /></button>
          </div>
        {:else}<span class="text-xs text-[var(--muted-foreground)]">Read only</span>{/if}
      </td>
    </tr>
  {/each}
</DataTable>
