<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { onMount } from "svelte"

  let { keyId }: { keyId: string } = $props()
  type Usage = {
    requests: { total: number; success: number; errors: number; cancelled: number }
    tokens: { input: number; output: number; total: number }
    estimatedCostMicroCents: number
    averageLatencyMs: number | null
    models: { provider: string; model: string; requests: number; totalTokens: number; estimatedCostMicroCents: number }[]
  }
  let days = $state(30)
  let loading = $state(false)
  let error = $state("")
  let usage = $state<Usage | null>(null)
  let controller: AbortController | undefined

  function cost(value: number) {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 4 }).format(value / 100_000_000)
  }

  async function load() {
    controller?.abort()
    const pending = new AbortController()
    controller = pending
    loading = true
    error = ""
    try {
      const response = await consoleFetch(`/api/v1/integration-access-keys/${keyId}/usage?days=${days}`, { signal: pending.signal })
      if (!response.ok) throw new Error("Usage could not be loaded")
      const result = await response.json()
      if (!pending.signal.aborted) usage = result.data
    } catch {
      if (!pending.signal.aborted) error = "Usage could not be loaded. Check your access and connection, then retry."
    } finally {
      if (!pending.signal.aborted) loading = false
    }
  }

  onMount(() => {
    void load()
    return () => controller?.abort()
  })
</script>

<div class="space-y-4">
  <div class="flex items-center gap-3">
    <label for="integration-usage-days">Reporting window</label>
    <select id="integration-usage-days" class="select-field" bind:value={days} onchange={() => void load()}>
      <option value={7}>Last 7 days</option>
      <option value={30}>Last 30 days</option>
      <option value={90}>Last 90 days</option>
    </select>
    <button type="button" class="btn-ghost" disabled={loading} onclick={() => void load()}>Refresh</button>
  </div>
  {#if error}
    <p role="alert" class="text-sm text-[var(--ellmgate-text-secondary)]">{error}</p>
  {:else if loading}
    <p role="status">Loading usage…</p>
  {:else if usage}
    <dl class="grid grid-cols-2 gap-4">
      <div class="card p-4"><dt>Recorded requests</dt><dd class="text-xl font-semibold">{usage.requests.total.toLocaleString()}</dd></div>
      <div class="card p-4"><dt>Recorded tokens</dt><dd class="text-xl font-semibold">{usage.tokens.total.toLocaleString()}</dd></div>
      <div class="card p-4"><dt>Estimated cost</dt><dd class="text-xl font-semibold">{cost(usage.estimatedCostMicroCents)}</dd></div>
      <div class="card p-4"><dt>Average latency</dt><dd class="text-xl font-semibold">{usage.averageLatencyMs === null ? "Unavailable" : `${usage.averageLatencyMs.toLocaleString()} ms`}</dd></div>
    </dl>
    <p class="text-sm text-[var(--ellmgate-text-secondary)]">{usage.requests.success} successful · {usage.requests.errors} errors or denials · {usage.requests.cancelled} cancelled</p>
    <div class="overflow-x-auto">
      <table class="w-full text-sm text-left">
        <thead><tr><th class="p-2">Model</th><th class="p-2">Usage records</th><th class="p-2">Tokens</th><th class="p-2">Estimated cost</th></tr></thead>
        <tbody>
          {#each usage.models as model (`${model.provider}/${model.model}`)}
            <tr class="border-t border-[var(--ellmgate-border)]"><td class="p-2 font-mono">{model.provider}/{model.model}</td><td class="p-2">{model.requests.toLocaleString()}</td><td class="p-2">{model.totalTokens.toLocaleString()}</td><td class="p-2">{cost(model.estimatedCostMicroCents)}</td></tr>
          {:else}<tr><td colspan="4" class="p-2">No model usage was recorded in this window.</td></tr>{/each}
        </tbody>
      </table>
    </div>
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">Request outcomes come from Gateway audit records; tokens and model counts come from recorded usage. Cost is an estimate where pricing was recorded, not a provider invoice. Rotation retains this key's attribution.</p>
  {/if}
</div>
