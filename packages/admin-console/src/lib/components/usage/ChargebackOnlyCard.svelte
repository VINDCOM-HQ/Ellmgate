<script lang="ts">
  let { fromDate = $bindable(), toDate = $bindable(), exportChargeback }: { fromDate: string; toDate: string; exportChargeback: () => Promise<void> } = $props()
</script>

<div class="card p-4 space-y-4" data-testid="usage-chargeback-only">
  <p class="text-sm text-[var(--ellmgate-text-secondary)]">Your role can export chargeback data. Usage analytics and limits need a usage view permission.</p>
  <div class="flex flex-wrap items-end gap-4">
    <div>
      <label for="chargeback-from" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">From (UTC)</label>
      <input id="chargeback-from" type="date" bind:value={fromDate} class="input-field" />
    </div>
    <div>
      <label for="chargeback-to" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">To (UTC)</label>
      <input id="chargeback-to" type="date" bind:value={toDate} class="input-field" />
    </div>
    <button onclick={exportChargeback} class="btn-primary">Export Chargeback CSV</button>
  </div>
</div>
