<script lang="ts">
  import Sheet from "#lib/components/Sheet.svelte"
  import Badge from "#lib/components/Badge.svelte"
  import { Check, ChevronRight, Lock, TriangleAlert } from "@lucide/svelte"
  import type { ModelType } from "@vindcom/platform-core/schemas/llm-config"
  import { MODEL_CATALOG_CARDS, isEmbeddingCatalogProvider, modelTypeBadgeVariant, modelTypeLabel } from "#lib/model-catalog-utils.ts"
  import {
    BEDROCK_GEO_PREFIXES,
    GOOGLE_SAFETY_CATEGORIES,
    GOOGLE_SAFETY_THRESHOLDS,
    MODEL_AUTH_TYPE_OPTIONS,
    OPENAI_REGIONS,
    CATALOGUE_PRICING_SOURCE_LABEL,
    INPUT_MODALITY_LABELS,
    INPUT_MODALITY_ORDER,
    REASONING_MODE_OPTIONS,
    overrideFieldsFrom,
    type InputModality,
    type ReasoningMode,
    type CataloguePricingState,
    type ModelAuthType,
    type ModelPricingRates,
    type ModelForm,
    type RoleSummary,
    type SupportedProvider,
  } from "./models-form-utils"

  let { sheetOpen = $bindable(), form = $bindable(), editingId, saving, availableRoles, visibleProviders, isLlmModelForm, canUseAdvancedModelConfig, cataloguePricing, catalogueOutputLimitLabel = null, handleOpenaiRegionChange, buildModelOptionsPreview, toggleModelRoleId, handleSave }: { sheetOpen: boolean; form: ModelForm; editingId: string | null; saving: boolean; availableRoles: readonly RoleSummary[]; visibleProviders: readonly SupportedProvider[]; isLlmModelForm: boolean; canUseAdvancedModelConfig: boolean; cataloguePricing: CataloguePricingState; catalogueOutputLimitLabel?: string | null; handleOpenaiRegionChange: (regionValue: string) => void; buildModelOptionsPreview: () => Record<string, unknown>; toggleModelRoleId: (roleId: string) => void; handleSave: () => Promise<void> } = $props()

  function catalogueRateCells(rates: ModelPricingRates): ReadonlyArray<{ label: string; value: number }> {
    return [
      { label: "Input / 1M tokens", value: rates.inputPerMillion },
      { label: "Output / 1M tokens", value: rates.outputPerMillion },
      { label: "Cache Read / 1M", value: rates.cacheReadPerMillion },
      { label: "Cache Write / 1M", value: rates.cacheWritePerMillion },
    ]
  }

  function toggleOverride() {
    const pricingOverride = !form.pricingOverride
    const blank = !form.pricingInput && !form.pricingOutput && !form.pricingCacheRead && !form.pricingCacheWrite
    const prefill = pricingOverride && blank && cataloguePricing.status === "priced" ? overrideFieldsFrom(cataloguePricing.rates) : {}
    form = { ...form, ...prefill, pricingOverride }
  }

  function toggleInputModality(modality: InputModality) {
    const chosen = form.inputModalities.includes(modality)
      ? form.inputModalities.filter((entry) => entry !== modality)
      : [...form.inputModalities, modality]
    form = { ...form, inputModalities: chosen }
  }
</script>

<Sheet bind:open={sheetOpen} title={editingId ? "Edit Model" : "Add Model"} description={editingId ? `Editing ${form.providerId}/${form.modelId}` : "Configure a provider, model type, and credentials."} width="xl">
  {#snippet content()}
  {#snippet apiKeyField(inputId: string, placeholder: string)}
    {#if editingId && form.hasExistingKey && !form.replacingKey}
      <div class="flex items-center gap-3">
        <span class="input-field font-mono flex items-center text-slate-400 select-none tracking-widest" aria-label="A key is stored and hidden">••••••••••••••••</span>
        <button type="button" class="btn-secondary whitespace-nowrap" onclick={() => { form = { ...form, replacingKey: true, apiKey: "" } }}>Replace key</button>
      </div>
    {:else}
      <div class="flex items-center gap-3">
        <input
          id={inputId}
          type="password"
          value={form.apiKey}
          {placeholder}
          class="input-field font-mono flex-1"
          autocomplete="off"
          oninput={(e) => { form = { ...form, apiKey: e.currentTarget.value } }}
        />
        {#if editingId && form.hasExistingKey}
          <button type="button" class="btn-ghost whitespace-nowrap" onclick={() => { form = { ...form, replacingKey: false, apiKey: "" } }}>Cancel</button>
        {/if}
      </div>
    {/if}
  {/snippet}
  <div class="p-6 space-y-4">
    <div>
      <label for="model-type" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Model Type</label>
      {#if editingId}
        <div class="flex items-center gap-2">
          <Badge variant={modelTypeBadgeVariant(form.modelType)}>{modelTypeLabel(form.modelType)}</Badge>
        </div>
      {:else}
        <select
          id="model-type"
          value={form.modelType}
          class="input-field"
          onchange={(e) => {
            const next = e.currentTarget.value as ModelType
            const providerStillValid = next !== "embedding" || !form.providerId || isEmbeddingCatalogProvider(form.providerId) || form.providerIsCustom
            form = {
              ...form,
              modelType: next,
              providerId: providerStillValid ? form.providerId : "",
              providerIsCustom: providerStillValid ? form.providerIsCustom : false,
            }
          }}
        >
          {#each MODEL_CATALOG_CARDS.filter((card) => card.selectable && card.id !== "all") as card}
            <option value={card.id}>{card.label}</option>
          {/each}
        </select>
      {/if}
    </div>
    <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
      <div>
        <label for="model-provider-id" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Provider</label>
        {#if editingId}
          <input
            id="model-provider-id"
            type="text"
            value={form.providerId}
            class="input-field"
            disabled
            readonly
          />
        {:else}
          <select
            id="model-provider-id"
            value={form.providerIsCustom ? "__custom__" : form.providerId}
            class="input-field"
            onchange={(e) => {
              const v = e.currentTarget.value
              form = v === "__custom__"
                ? { ...form, providerIsCustom: true, providerId: "openai-compatible" }
                : { ...form, providerIsCustom: false, providerId: v }
            }}
          >
            <option value="" disabled>Select a provider…</option>
            {#each visibleProviders as p}
              <option value={p.id}>{p.label}</option>
            {/each}
            <option value="__custom__">Custom (OpenAI-compatible)…</option>
          </select>
          {#if form.providerIsCustom}
            <p class="mt-1 text-xs text-slate-400">Saved as provider <code>openai-compatible</code>. Set the Base URL below to the provider's endpoint (with or without a trailing <code>/v1</code>). A host outside the built-in vendor list must also be added to <code>GATEWAY_ALLOWED_PROVIDER_HOSTS</code> on the gateway.</p>
          {/if}
        {/if}
      </div>
      <div>
        <label for="model-model-id" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Model ID</label>
        <input
          id="model-model-id"
          type="text"
          value={form.modelId}
          placeholder={form.modelType === "embedding" ? "e.g. text-embedding-3-small" : "e.g. claude-sonnet-4-5-20250929"}
          class="input-field"
          disabled={!!editingId}
          oninput={(e) => { form = { ...form, modelId: e.currentTarget.value } }}
        />
        {#if catalogueOutputLimitLabel}
          <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">{catalogueOutputLimitLabel}</p>
        {/if}
      </div>
    </div>
    <div>
      <label for="model-auth-type" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Authentication Type</label>
      <select
        id="model-auth-type"
        value={form.authType}
        class="input-field"
        onchange={(e) => {
          const next = e.currentTarget.value as ModelAuthType
          form = { ...form, authType: next }
        }}
      >
        {#each MODEL_AUTH_TYPE_OPTIONS as option (option.value)}
          <option value={option.value}>{option.label}</option>
        {/each}
      </select>
      <p class="mt-1 text-xs text-slate-400">Supported: provider API keys and provider-specific credentials (Azure, AWS Bedrock, Google Vertex, custom base URLs and local runtimes). Subscription OAuth sign-in such as Claude Pro/Max is not supported.</p>
    </div>
    {#if form.authType === "api_key"}
      <div>
        <label for="model-api-key" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">API Key</label>
        {@render apiKeyField("model-api-key", "Provider API key (e.g. sk-ant-...)")}
        <p class="mt-1 text-xs text-slate-400">This key is distributed to agents via enterprise config. It is encrypted at rest and never returned to this page.</p>
      </div>
    {/if}
    <div>
      <label for="model-base-url" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">
        Base URL {form.providerId === "ollama" ? "(required)" : "(optional)"}
      </label>
      <input
        id="model-base-url"
        type="text"
        value={form.baseURL}
        placeholder={form.providerId === "ollama" ? "http://ollama.internal:11434" : "Custom API endpoint (leave empty for default)"}
        class="input-field font-mono"
        oninput={(e) => { form = { ...form, baseURL: e.currentTarget.value } }}
      />
      {#if form.providerId === "ollama"}
        <p class="mt-1 text-xs text-slate-400">Host root of your self-hosted Ollama, with or without a trailing <code>/v1</code>. A private/HTTP host must be allowlisted via <code>ELLMGATE_OUTBOUND_ALLOWLIST</code> (admin console) and <code>GATEWAY_ALLOWED_PROVIDER_HOSTS</code> (gateway).</p>
      {/if}
    </div>
    {#if form.providerId.toLowerCase().includes("azure")}
      <div>
        <label for="model-api-version" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">API Version (optional)</label>
        <input
          id="model-api-version"
          type="text"
          value={form.apiVersion}
          placeholder="leave empty — uses the v1 GA API (recommended)"
          class="input-field font-mono"
          oninput={(e) => { form = { ...form, apiVersion: e.currentTarget.value } }}
        />
        <p class="mt-1 text-xs text-slate-400"><strong>Leave empty</strong> to use Azure's v1 GA API (no dated <code>api-version</code> — supports current models including GPT-5, no monthly version chasing). Only set a value (e.g. <code>2025-04-01-preview</code>) to pin a specific dated preview. The <strong>Model ID must equal your Azure deployment name</strong>, and the Base URL is the resource root (<code>https://&lt;resource&gt;.openai.azure.com</code>).</p>
      </div>
    {/if}
    {#if form.providerId.toLowerCase().includes("openai") && !form.providerId.toLowerCase().includes("azure")}
      <div>
        <label for="model-openai-region" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Data Residency Region</label>
        <select
          id="model-openai-region"
          value={form.openaiRegion}
          class="input-field"
          onchange={(e) => handleOpenaiRegionChange(e.currentTarget.value)}
        >
          {#each OPENAI_REGIONS as r}
            <option value={r.value}>{r.label}{r.value === "us" || r.value === "eu" ? " (storage + processing)" : r.value ? " (storage only)" : ""}</option>
          {/each}
        </select>
        <p class="mt-1 text-xs text-slate-400">Sets the Base URL to the region-specific OpenAI endpoint. US and EU support both data storage and inference processing; other regions store data locally but inference may occur elsewhere.</p>
      </div>
    {/if}
    {#if form.providerId === "amazon-bedrock"}
      <div>
        <label for="model-bedrock-region" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">AWS Region</label>
        <input
          id="model-bedrock-region"
          type="text"
          value={form.bedrockRegion}
          placeholder="e.g. us-east-1, ap-southeast-2"
          class="input-field font-mono"
          oninput={(e) => { form = { ...form, bedrockRegion: e.currentTarget.value } }}
        />
        <p class="mt-1 text-xs text-slate-400">
          The AWS region where your Bedrock access is provisioned. Defaults to <code class="font-mono bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))] px-1 rounded">us-east-1</code> if left empty.
          The agent automatically applies cross-region inference prefixes (e.g. <code class="font-mono bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))] px-1 rounded">us.anthropic.claude-sonnet-4-5</code>)
          based on this region, so enter the region only — not a prefixed model ID.
        </p>
      </div>
    {/if}
    <div class="flex items-center gap-2">
      <input
        type="checkbox"
        checked={form.enabled}
        id="model-enabled"
        onchange={() => { form = { ...form, enabled: !form.enabled } }}
      />
      <label for="model-enabled" class="text-sm text-[var(--ellmgate-text)]">Enabled</label>
    </div>
    {#if isLlmModelForm}
    <div class="flex items-center gap-2">
      <input
        type="checkbox"
        checked={form.isSmallModel}
        id="model-is-small"
        onchange={() => { form = { ...form, isSmallModel: !form.isSmallModel } }}
      />
      <label for="model-is-small" class="text-sm text-[var(--ellmgate-text)]">Fast model for lightweight tasks</label>
    </div>
    <p class="-mt-1 text-xs text-slate-400">The agent uses this model for titles, summaries and other lightweight calls. Pick a small/fast model (e.g. a 3B Ollama tag) to speed up simple requests. Only one model should be flagged.</p>
    <div>
      <label for="model-reasoning" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Reasoning effort</label>
      <select
        id="model-reasoning"
        class="input-field text-sm"
        value={form.reasoning}
        onchange={(event) => { form = { ...form, reasoning: event.currentTarget.value as ReasoningMode } }}
      >
        {#each REASONING_MODE_OPTIONS as option (option.value)}
          <option value={option.value}>{option.label}</option>
        {/each}
      </select>
      <p class="mt-1 text-xs text-slate-400">Decides whether the gateway sends a turn's reasoning effort to the provider and whether the agent offers the low/medium/high effort picker. Choose reasoning model for self-hosted reasoning models (e.g. deepseek-r1, qwen3, gpt-oss) and not a reasoning model for models like gemma or llama.</p>
    </div>
    <div>
      <div class="flex items-center gap-2">
        <input
          type="checkbox"
          checked={form.inputModalitiesOverride}
          id="model-inputs-override"
          onchange={() => { form = { ...form, inputModalitiesOverride: !form.inputModalitiesOverride } }}
        />
        <label for="model-inputs-override" class="text-sm text-[var(--ellmgate-text)]">Set the accepted inputs</label>
      </div>
      <p class="mt-1 text-xs text-slate-400">The gateway refuses an image or PDF the model does not accept before it reaches the provider. Without this setting it uses the model catalogue's value, and a model the catalogue does not list accepts every input.</p>
      {#if form.inputModalitiesOverride}
        <fieldset class="mt-2 flex flex-wrap gap-3" aria-label="Accepted inputs">
          {#each INPUT_MODALITY_ORDER as modality (modality)}
            <label class="flex items-center gap-1 text-sm text-[var(--ellmgate-text)]">
              <input
                type="checkbox"
                checked={modality === "text" || form.inputModalities.includes(modality)}
                disabled={modality === "text"}
                onchange={() => toggleInputModality(modality)}
              />
              {INPUT_MODALITY_LABELS[modality]}
            </label>
          {/each}
        </fieldset>
      {/if}
    </div>
    {/if}
    {#if form.authType === "api_key"}
      <div>
        <span class="block text-sm font-medium text-[var(--ellmgate-text)] mb-2">Pricing</span>
        {#if cataloguePricing.status === "priced"}
          <p class="mb-2 text-xs text-slate-400">
            Pricing: from model catalogue ({CATALOGUE_PRICING_SOURCE_LABEL[cataloguePricing.source]}){form.pricingOverride ? ". Your override below replaces it." : "."}
          </p>
          <div class="grid grid-cols-2 md:grid-cols-4 gap-3">
            {#each catalogueRateCells(cataloguePricing.rates) as cell (cell.label)}
              <div>
                <span class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">{cell.label}</span>
                <span class="input-field text-sm flex items-center text-slate-400 select-none" aria-label={`Catalogue ${cell.label}`}>${cell.value}</span>
              </div>
            {/each}
          </div>
        {:else if cataloguePricing.status === "unpriced"}
          <p class="mb-2 text-xs text-amber-600 dark:text-amber-400">Not in the catalogue — no cost will be recorded unless you set an override.</p>
        {:else if cataloguePricing.status === "loading"}
          <p class="mb-2 text-xs text-slate-400">Looking up catalogue pricing…</p>
        {:else if cataloguePricing.status === "not_loaded"}
          <p class="mb-2 text-xs text-amber-600 dark:text-amber-400">The model catalogue has not loaded yet. Catalogue pricing applies once it loads; until then no cost is recorded unless you set an override.</p>
        {:else if cataloguePricing.status === "error"}
          <p class="mb-2 text-xs text-amber-600 dark:text-amber-400">Catalogue pricing could not be read. Try again later, or set an override.</p>
        {:else}
          <p class="mb-2 text-xs text-slate-400">Select a provider and model ID to see the catalogue pricing.</p>
        {/if}
        <div class="flex items-center gap-2 mt-3 mb-2">
          <input
            type="checkbox"
            checked={form.pricingOverride}
            id="model-pricing-override"
            onchange={toggleOverride}
          />
          <label for="model-pricing-override" class="text-sm font-medium text-[var(--ellmgate-text)]">
            Override catalogue pricing
          </label>
        </div>
        {#if form.pricingOverride}
          <div class="grid grid-cols-2 md:grid-cols-4 gap-3 mt-2">
            <div>
              <label for="pricing-input" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Input / 1M tokens</label>
              <input id="pricing-input" type="number" step="any" min="0" value={form.pricingInput} placeholder="Required" class="input-field text-sm"
                oninput={(e) => { form = { ...form, pricingInput: e.currentTarget.value } }} />
            </div>
            <div>
              <label for="pricing-output" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Output / 1M tokens</label>
              <input id="pricing-output" type="number" step="any" min="0" value={form.pricingOutput} placeholder="Required" class="input-field text-sm"
                oninput={(e) => { form = { ...form, pricingOutput: e.currentTarget.value } }} />
            </div>
            <div>
              <label for="pricing-cache-read" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Cache Read / 1M</label>
              <input id="pricing-cache-read" type="number" step="any" min="0" value={form.pricingCacheRead} placeholder="Optional" class="input-field text-sm"
                oninput={(e) => { form = { ...form, pricingCacheRead: e.currentTarget.value } }} />
            </div>
            <div>
              <label for="pricing-cache-write" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Cache Write / 1M</label>
              <input id="pricing-cache-write" type="number" step="any" min="0" value={form.pricingCacheWrite} placeholder="Optional" class="input-field text-sm"
                oninput={(e) => { form = { ...form, pricingCacheWrite: e.currentTarget.value } }} />
            </div>
          </div>
          <p class="mt-1 text-xs text-slate-400">USD per million tokens (e.g. 3 = $3/M input). A blank cache rate uses the catalogue cache rate, else the input rate. Enter 0 to record the model as free.</p>
        {/if}
        {#if cataloguePricing.status === "priced"}
          <div class="mt-2 flex items-start gap-2 rounded-lg bg-amber-50 dark:bg-amber-950/20 p-2.5">
            <TriangleAlert class="h-3.5 w-3.5 shrink-0 text-amber-500 mt-0.5" />
            <p class="text-[11px] text-amber-700 dark:text-amber-400">
              Catalogue pricing comes from <span class="font-medium">models.dev</span> (community-maintained) and may lag or differ from a provider's official list prices. Set an override if you have negotiated or private rates.
            </p>
          </div>
        {/if}
      </div>
    {:else}
      <p class="text-xs text-slate-400">Cost tracking is not applicable for subscription-based models (costs are zeroed automatically by the auth plugin).</p>
    {/if}
    <div>
      <span class="block text-sm font-medium text-[var(--ellmgate-text)] mb-2">Restrict to Roles (optional)</span>
      {#if availableRoles.length === 0}
        <p class="text-xs text-[var(--ellmgate-text-secondary)] py-1">No roles defined. Model will be available to all users.</p>
      {:else}
        <div class="flex flex-wrap gap-2">
          {#each availableRoles as role}
            <button
              class="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm transition-colors
                {form.selectedRoleIds.includes(role.id)
                  ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/30 text-blue-700 dark:text-blue-400'
                  : 'border-[var(--ellmgate-border)] text-[var(--ellmgate-text-secondary)] hover:border-slate-300'}"
              onclick={() => toggleModelRoleId(role.id)}
            >
              {#if form.selectedRoleIds.includes(role.id)}
                <Check class="h-3.5 w-3.5" />
              {/if}
              {role.name}
            </button>
          {/each}
        </div>
        <p class="mt-1 text-xs text-slate-400">
          {form.selectedRoleIds.length === 0
            ? "No roles selected - model available to ALL users."
            : `Model restricted to ${form.selectedRoleIds.length} selected role${form.selectedRoleIds.length === 1 ? "" : "s"}.`}
        </p>
      {/if}
    </div>
    {#if isLlmModelForm}
    <div class="{!canUseAdvancedModelConfig ? 'opacity-50' : ''}">
      <button
        type="button"
        class="flex items-center gap-2 text-sm font-medium text-[var(--ellmgate-text)] hover:text-slate-900 dark:hover:text-white transition-colors disabled:pointer-events-none"
        disabled={!canUseAdvancedModelConfig}
        onclick={() => { form = { ...form, showModelOptions: !form.showModelOptions } }}
      >
        <ChevronRight class="h-4 w-4 transition-transform {form.showModelOptions ? 'rotate-90' : ''}" />
        Model Options
        {#if !canUseAdvancedModelConfig}
          <span class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold bg-[color-mix(in_srgb,var(--ellmgate-accent)_14%,transparent)] text-[var(--ellmgate-accent)]">
            <Lock class="h-2.5 w-2.5" />Enterprise
          </span>
        {:else if Object.keys(buildModelOptionsPreview()).length > 0}
          <span class="text-xs text-blue-500 dark:text-blue-400">({Object.keys(buildModelOptionsPreview()).length} set)</span>
        {/if}
      </button>
      {#if !canUseAdvancedModelConfig && editingId && Object.keys(buildModelOptionsPreview()).length > 0}
        <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]" data-testid="stored-model-options-kept">
          Saving keeps these model options unchanged. They apply again when an Enterprise licence is active.
        </p>
      {/if}
      {#if form.showModelOptions}
        {@const isAnthropic = form.providerId === "anthropic"}
        {@const isBedrock = form.providerId === "amazon-bedrock"}
        {@const isOpenAINative = form.providerId === "openai"}
        {@const isGoogle = form.providerId.toLowerCase().includes("google") || form.providerId.toLowerCase().includes("gemini") || form.providerId.toLowerCase().includes("vertex")}
        {@const isMistral = form.providerId.toLowerCase().includes("mistral")}
        {@const isCohere = form.providerId.toLowerCase().includes("cohere")}
        <div class="mt-3 space-y-5 pl-6 border-l-2 border-[var(--ellmgate-border)]">

          <div>
            <h4 class="mb-3 text-xs font-semibold uppercase tracking-wide text-[var(--ellmgate-text-secondary)]">Generation</h4>
            <div class="space-y-3">
              <div class="grid grid-cols-2 gap-3">
                <div>
                  <label for="opt-max-tokens" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Max Output Tokens</label>
                  <input id="opt-max-tokens" type="number" min="1" step="1" value={form.maxOutputTokens} placeholder="Provider default" class="input-field text-sm"
                    oninput={(e) => { form = { ...form, maxOutputTokens: e.currentTarget.value } }} />
                </div>
                <div>
                  <label for="opt-seed" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Seed</label>
                  <input id="opt-seed" type="number" step="1" value={form.seed} placeholder="None (non-deterministic)" class="input-field text-sm"
                    oninput={(e) => { form = { ...form, seed: e.currentTarget.value } }} />
                </div>
              </div>
              <div class="grid grid-cols-3 gap-3">
                <div>
                  <label for="opt-temp-default" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Temperature Default</label>
                  <input id="opt-temp-default" type="number" min="0" max="2" step="0.1" value={form.temperatureDefault} placeholder="Provider default" class="input-field text-sm"
                    oninput={(e) => { form = { ...form, temperatureDefault: e.currentTarget.value } }} />
                </div>
                <div>
                  <label for="opt-temp-min" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Temperature Min</label>
                  <input id="opt-temp-min" type="number" min="0" max="2" step="0.1" value={form.temperatureMin} placeholder="0" class="input-field text-sm"
                    oninput={(e) => { form = { ...form, temperatureMin: e.currentTarget.value } }} />
                </div>
                <div>
                  <label for="opt-temp-max" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Temperature Max</label>
                  <input id="opt-temp-max" type="number" min="0" max="2" step="0.1" value={form.temperatureMax} placeholder="2" class="input-field text-sm"
                    oninput={(e) => { form = { ...form, temperatureMax: e.currentTarget.value } }} />
                </div>
              </div>
              <div class="grid grid-cols-2 gap-3">
                <div>
                  <label for="opt-top-p" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Top P</label>
                  <input id="opt-top-p" type="number" min="0" max="1" step="0.05" value={form.topP} placeholder="Provider default" class="input-field text-sm"
                    oninput={(e) => { form = { ...form, topP: e.currentTarget.value } }} />
                </div>
                <div>
                  <label for="opt-top-k" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Top K</label>
                  <input id="opt-top-k" type="number" min="1" step="1" value={form.topK} placeholder="Provider default" class="input-field text-sm"
                    oninput={(e) => { form = { ...form, topK: e.currentTarget.value } }} />
                </div>
              </div>
              {#if !isAnthropic}
                <div class="grid grid-cols-2 gap-3">
                  <div>
                    <label for="opt-freq-penalty" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Frequency Penalty</label>
                    <input id="opt-freq-penalty" type="number" min="-2" max="2" step="0.1" value={form.frequencyPenalty} placeholder="0" class="input-field text-sm"
                      oninput={(e) => { form = { ...form, frequencyPenalty: e.currentTarget.value } }} />
                  </div>
                  <div>
                    <label for="opt-pres-penalty" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Presence Penalty</label>
                    <input id="opt-pres-penalty" type="number" min="-2" max="2" step="0.1" value={form.presencePenalty} placeholder="0" class="input-field text-sm"
                      oninput={(e) => { form = { ...form, presencePenalty: e.currentTarget.value } }} />
                  </div>
                </div>
              {/if}
              <div>
                <label for="opt-stop-seq" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Stop Sequences</label>
                <input id="opt-stop-seq" type="text" value={form.stopSequences} placeholder="Comma-separated, e.g. \n\n, END" class="input-field text-sm"
                  oninput={(e) => { form = { ...form, stopSequences: e.currentTarget.value } }} />
              </div>
            </div>
          </div>

          {#if !isAnthropic}
            <div>
              <h4 class="mb-3 text-xs font-semibold uppercase tracking-wide text-[var(--ellmgate-text-secondary)]">Output</h4>
              <div class="grid grid-cols-2 gap-3">
                <div>
                  <label for="opt-response-format" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Response Format</label>
                  <select id="opt-response-format" value={form.responseFormatPolicy} class="input-field text-sm"
                    onchange={(e) => { form = { ...form, responseFormatPolicy: e.currentTarget.value as "" | "text" | "json" } }}>
                    <option value="">Default</option>
                    <option value="text">Text</option>
                    <option value="json">JSON mode</option>
                  </select>
                </div>
                {#if isOpenAINative}
                  <div>
                    <label for="opt-service-tier" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Service Tier</label>
                    <select id="opt-service-tier" value={form.serviceTier} class="input-field text-sm"
                      onchange={(e) => { form = { ...form, serviceTier: e.currentTarget.value as "" | "auto" | "default" | "flex" } }}>
                      <option value="">Default</option>
                      <option value="auto">Auto</option>
                      <option value="default">Standard</option>
                      <option value="flex">Flex (batch / async)</option>
                    </select>
                  </div>
                {/if}
              </div>
            </div>
          {/if}

          {#if isAnthropic}
            <div>
              <h4 class="mb-3 text-xs font-semibold uppercase tracking-wide text-[var(--ellmgate-text-secondary)]">Anthropic</h4>
              <div class="grid grid-cols-2 gap-3">
                <div>
                  <label for="opt-inference-geo" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Inference Geography</label>
                  <select id="opt-inference-geo" value={form.anthropicInferenceGeo} class="input-field text-sm"
                    onchange={(e) => { form = { ...form, anthropicInferenceGeo: e.currentTarget.value as "" | "us" | "global" } }}>
                    <option value="">Default (global)</option>
                    <option value="us">US only (1.1× pricing)</option>
                    <option value="global">Global</option>
                  </select>
                  <p class="mt-1 text-xs text-slate-400">Restricts inference to US data centres.</p>
                </div>
              </div>
            </div>
          {/if}

          {#if isBedrock}
            <div>
              <h4 class="mb-3 text-xs font-semibold uppercase tracking-wide text-[var(--ellmgate-text-secondary)]">AWS Bedrock</h4>
              <div class="grid grid-cols-2 gap-3">
                <div>
                  <label for="opt-bedrock-geo" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Cross-Region Inference Prefix</label>
                  <select id="opt-bedrock-geo" value={form.bedrockGeoPrefix} class="input-field text-sm"
                    onchange={(e) => { form = { ...form, bedrockGeoPrefix: e.currentTarget.value as "" | "global" | "us" | "us-gov" | "eu" | "apac" | "au" | "ca" | "jp" } }}>
                    {#each BEDROCK_GEO_PREFIXES as p}
                      <option value={p.value}>{p.label}</option>
                    {/each}
                  </select>
                  <p class="mt-1 text-xs text-slate-400">Prepends a regional prefix to the model ID for Bedrock cross-region inference (e.g. <code class="font-mono bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))] px-1 rounded">us.</code>).</p>
                </div>
              </div>
            </div>
          {/if}

          {#if isMistral || isCohere || isGoogle}
            <div>
              <h4 class="mb-3 text-xs font-semibold uppercase tracking-wide text-[var(--ellmgate-text-secondary)]">Provider Safety</h4>
              <div class="space-y-3">
                {#if isMistral}
                  <div class="grid grid-cols-2 gap-3">
                    <div>
                      <label for="opt-mistral-safe" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Safe Prompt</label>
                      <select id="opt-mistral-safe" value={form.mistralSafePrompt} class="input-field text-sm"
                        onchange={(e) => { form = { ...form, mistralSafePrompt: e.currentTarget.value as "" | "true" | "false" } }}>
                        <option value="">Default</option>
                        <option value="true">Enabled</option>
                        <option value="false">Disabled</option>
                      </select>
                      <p class="mt-1 text-xs text-slate-400">Prepends a safety system prompt to conversations.</p>
                    </div>
                  </div>
                {/if}
                {#if isCohere}
                  <div class="grid grid-cols-2 gap-3">
                    <div>
                      <label for="opt-cohere-safety" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Safety Mode</label>
                      <select id="opt-cohere-safety" value={form.cohereSafetyMode} class="input-field text-sm"
                        onchange={(e) => { form = { ...form, cohereSafetyMode: e.currentTarget.value as "" | "CONTEXTUAL" | "STRICT" | "OFF" } }}>
                        <option value="">Default</option>
                        <option value="CONTEXTUAL">Contextual</option>
                        <option value="STRICT">Strict</option>
                        <option value="OFF">Off</option>
                      </select>
                      <p class="mt-1 text-xs text-slate-400">Controls Cohere's built-in safety filtering.</p>
                    </div>
                  </div>
                {/if}
                {#if isGoogle}
                  <div>
                    <span class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-2">Safety Thresholds</span>
                    <div class="grid grid-cols-2 gap-3">
                      {#each GOOGLE_SAFETY_CATEGORIES as cat}
                        <div>
                          <label for="opt-gsafety-{cat.key}" class="block text-xs text-[var(--ellmgate-text-secondary)] mb-1">{cat.label}</label>
                          <select id="opt-gsafety-{cat.key}" value={form[cat.key]} class="input-field text-sm"
                            onchange={(e) => { form = { ...form, [cat.key]: e.currentTarget.value } }}>
                            {#each GOOGLE_SAFETY_THRESHOLDS as t}
                              <option value={t.value}>{t.label}</option>
                            {/each}
                          </select>
                        </div>
                      {/each}
                    </div>
                    <p class="mt-2 text-xs text-slate-400">Per-category harm thresholds for Gemini / Vertex AI models.</p>
                  </div>
                {/if}
              </div>
            </div>
          {/if}

          <p class="text-xs text-slate-400">Leave fields empty to use provider defaults. Values set here are enforced across all agents using this model.</p>
        </div>
      {/if}
    </div>
    {/if}
  </div>
  {/snippet}
  {#snippet footer()}
    <div class="flex items-center justify-end gap-3 px-6 py-4">
      <button class="btn-secondary" onclick={() => { sheetOpen = false }}>Cancel</button>
      <button class="btn-primary" onclick={handleSave} disabled={saving || !form.providerId || !form.modelId}>
        {saving ? "Saving..." : editingId ? "Update Model" : "Create Model"}
      </button>
    </div>
  {/snippet}
</Sheet>
