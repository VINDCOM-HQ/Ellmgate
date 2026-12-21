<script lang="ts">
  import UsageBarChart from "#lib/components/UsageBarChart.svelte"
  import { formatCost, formatTokens, totalTokensFromRow } from "#lib/utils/usage-metrics.ts"
  import { PersonaActivityView } from "#lib/personas/persona-activity-view.ts"

  let { usage, name }: { usage: PersonaActivityView.Usage; name: string } = $props()

  const spend = $derived(PersonaActivityView.spend(usage.total))
  const coverage = $derived(PersonaActivityView.coverageLine(usage.unattributed, usage.period))
  const tokens = $derived(totalTokensFromRow(usage.total))
</script>

<section class="card overflow-hidden" aria-labelledby="persona-usage-title" data-testid="persona-usage">
  <div class="space-y-5 p-6">
    <div class="flex flex-wrap items-baseline justify-between gap-2">
      <h2 id="persona-usage-title" class="text-lg font-semibold">Usage</h2>
      <p class="font-mono text-xs tabular-nums text-[var(--muted-foreground)]">Last 30 days, {usage.range.from} to {usage.range.to}</p>
    </div>
    {#if spend}
      <dl class="usage-facts">
        <div><dt>Cost</dt><dd>{spend.cost}</dd></div>
        <div><dt>Requests</dt><dd>{usage.total.requestCount.toLocaleString()}</dd></div>
        <div><dt>Tokens</dt><dd>{formatTokens(tokens)}</dd></div>
        <div><dt>People</dt><dd>{usage.peopleCount.toLocaleString()}</dd></div>
      </dl>
      <UsageBarChart rows={[...usage.daily]} from={usage.range.from} to={usage.range.to} view="day" title="Tokens per day" />
      {#if usage.people.length > 0}
        <div class="overflow-x-auto">
          <table class="data-table w-full text-left text-sm">
            <caption class="sr-only">People who used {name} most</caption>
            <thead>
              <tr><th>Person</th><th class="text-right">Cost</th><th class="text-right">Requests</th></tr>
            </thead>
            <tbody>
              {#each usage.people as person (person.label)}
                <tr>
                  <td>{person.label}</td>
                  <td class="text-right font-mono tabular-nums">{formatCost(person.costMicroCents)}</td>
                  <td class="text-right font-mono tabular-nums">{person.requestCount.toLocaleString()}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    {:else}
      <p class="text-sm text-[var(--muted-foreground)]">No usage recorded for <code>{name}</code> in the last 30 days.</p>
    {/if}
    <p class="usage-note">
      Counts usage that records the persona that answered: Desktop, TUI, VS Code, the console assistant and console chat. {PersonaActivityView.REPORTED_BY_CLIENT} Older Desktop, TUI and VS Code usage, recorded before they reported the persona, is not counted.
      {#if coverage}<span class="block">{coverage}</span>{/if}
      <a class="link-primary" href="/usage">Open Usage &amp; Limits</a>
    </p>
  </div>
</section>

<style>
  .usage-facts {
    display: grid;
    gap: 0.75rem 1.5rem;
    grid-template-columns: repeat(auto-fit, minmax(8rem, 1fr));
  }

  .usage-facts dt {
    font-size: 0.75rem;
    color: var(--muted-foreground);
  }

  .usage-facts dd {
    font-family: var(--font-mono);
    font-size: 1.25rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }

  .usage-note {
    border-left: 2px solid color-mix(in srgb, var(--ellmgate-text-secondary) 40%, transparent);
    padding-left: 0.75rem;
    font-size: 0.75rem;
    line-height: 1.25rem;
    color: var(--muted-foreground);
  }
</style>
