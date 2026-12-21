<script lang="ts">
  import Sheet from "#lib/components/Sheet.svelte"
  import { ExternalLink } from "@lucide/svelte"
  import { USAGE_DOCS } from "./usage-copy.ts"

  let { open = $bindable(false) }: { open?: boolean } = $props()

  const panel = "space-y-2 rounded-lg border border-[var(--ellmgate-border)] bg-[var(--ellmgate-background)] p-4 text-[var(--ellmgate-text-secondary)]"
  const link = "inline-flex items-center gap-1 text-[var(--ellmgate-primary)] hover:underline underline-offset-4"
</script>

<Sheet bind:open title="Usage & Limits" width="2xl">
  {#snippet content()}
    <div class="space-y-6 px-6 py-5 text-sm text-[var(--ellmgate-text)]">
      <p class="text-[var(--ellmgate-text-secondary)]">
        See what your organisation uses and cap it. The gateway checks token limits and gateway budgets before every request, for every client.
      </p>

      <section class="space-y-2" aria-labelledby="usage-help-analytics">
        <h3 id="usage-help-analytics" class="font-semibold">Analytics</h3>
        <div class={panel}>
          <p>Days are UTC. Cost is <strong class="text-[var(--ellmgate-text)]">known cost</strong>: unpriced requests add tokens but no cost, and are counted on their own. Total tokens are input + output + cache write.</p>
          <p><strong class="text-[var(--ellmgate-text)]">Pending reservations</strong> are amounts the gateway set aside before sending a request and has not yet settled against the provider's reported usage. They are not part of the recorded usage for the range.</p>
          <a href={USAGE_DOCS.analytics} target="_blank" rel="noopener noreferrer" class={link}>Analytics guide <ExternalLink class="h-3.5 w-3.5" /></a>
        </div>
      </section>

      <section class="space-y-2" aria-labelledby="usage-help-limits">
        <h3 id="usage-help-limits" class="font-semibold">Token limits</h3>
        <div class={panel}>
          <p>Daily or monthly caps on tokens, known cost or both, for everyone (global), a role or a department. Global and role limits count each person's own usage; a department limit shares one total across the department and those below it.</p>
          <p>Only active limits are enforced: enabled, started and not ended. The first limit reached stops the request.</p>
          <a href={USAGE_DOCS.tokenLimits} target="_blank" rel="noopener noreferrer" class={link}>Token limits guide <ExternalLink class="h-3.5 w-3.5" /></a>
        </div>
      </section>

      <section class="space-y-2" aria-labelledby="usage-help-budgets">
        <h3 id="usage-help-budgets" class="font-semibold">Gateway budgets</h3>
        <div class={panel}>
          <p>Caps on requests, tokens or estimated cost for everyone, a user, a role, a department or an integration key. They cover every caller: integration keys, the WebUI, and the TUI, Desktop and VS Code. A request must fit both its budgets and its token limits.</p>
          <p><strong class="text-[var(--ellmgate-text)]">Hard</strong> budgets refuse requests once reached. <strong class="text-[var(--ellmgate-text)]">Soft</strong> budgets let requests continue; the first request that reaches one each period carries a warning, is audited and marks the budget.</p>
          <p>Token and cost limits need a bounded request and model pricing; a request the gateway cannot estimate is refused. Cost limits use estimates, not provider invoices. Usage that is never reported keeps its reservation.</p>
          <p>Saving a budget for the same subject, period, provider and model as another replaces that budget's limits.</p>
          <a href={USAGE_DOCS.gatewayBudgets} target="_blank" rel="noopener noreferrer" class={link}>Gateway budgets guide <ExternalLink class="h-3.5 w-3.5" /></a>
        </div>
      </section>

      <a href={USAGE_DOCS.page} target="_blank" rel="noopener noreferrer" class={link}>Read the full Usage and Limits guide <ExternalLink class="h-3.5 w-3.5" /></a>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="flex justify-end px-6 py-4"><button class="btn-primary" onclick={() => { open = false }}>Got it</button></div>
  {/snippet}
</Sheet>
