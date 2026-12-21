<script lang="ts">
  import { PersonaActivityView } from "#lib/personas/persona-activity-view.ts"

  let { triggers }: { triggers: PersonaActivityView.Triggers } = $props()

  const rows = $derived(triggers.results.map((result) => ({ result, row: PersonaActivityView.triggerRow(result) })))
</script>

<section class="card overflow-hidden" aria-labelledby="trigger-results-title" data-testid="trigger-results">
  <div class="space-y-4 p-6">
    <div class="flex flex-wrap items-baseline justify-between gap-2">
      <div>
        <h2 id="trigger-results-title" class="text-lg font-semibold">Trigger results</h2>
        <p class="text-sm text-[var(--muted-foreground)]">Recent runs of this harness's triggers, as devices reported them to the audit log.</p>
      </div>
      <a class="link-primary text-sm" href="/audit-log?activity=harness_triggers">Open in the audit log</a>
    </div>
    {#if triggers.configured === 0}
      <p class="text-sm text-[var(--muted-foreground)]">This harness has no triggers.</p>
    {:else if rows.length === 0}
      <p class="text-sm text-[var(--muted-foreground)]">No trigger has run yet.</p>
    {:else}
      <div class="overflow-x-auto">
        <table class="data-table w-full text-left text-sm">
          <caption class="sr-only">Trigger results, newest first</caption>
          <thead>
            <tr><th>Time</th><th>Trigger</th><th>Result</th><th>Person</th></tr>
          </thead>
          <tbody>
            {#each rows as { result, row } (result.id)}
              <tr>
                <td class="whitespace-nowrap font-mono text-xs tabular-nums">{new Date(result.at).toLocaleString()}</td>
                <td>
                  <span class="block">{row.when}: {row.what}</span>
                  <code class="text-xs text-[var(--muted-foreground)]">{row.name}</code>
                </td>
                <td>
                  <span class="badge badge-gray gap-1.5"><span class="status-dot" data-tone={row.tone} aria-hidden="true"></span>{row.outcome}</span>
                  {#if row.code}
                    <span class="mt-1 block text-xs text-[var(--muted-foreground)]">{row.reason ?? "Outcome"} <code>{row.code}</code></span>
                  {/if}
                </td>
                <td class="text-[var(--muted-foreground)]">{result.actor}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
    <p class="trigger-note">
      Matched by trigger, so another persona with the same trigger shows the same runs.
      {#if !triggers.fullDetail}
        <span class="block">Without the Enterprise audit trail, devices report only refused triggers, without the reason code.</span>
      {/if}
    </p>
  </div>
</section>

<style>
  .trigger-note {
    border-left: 2px solid color-mix(in srgb, var(--ellmgate-text-secondary) 40%, transparent);
    padding-left: 0.75rem;
    font-size: 0.75rem;
    line-height: 1.25rem;
    color: var(--muted-foreground);
  }
</style>
