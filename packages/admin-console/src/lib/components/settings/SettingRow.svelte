<script lang="ts">
  import type { Snippet } from "svelte"
  import { learnMoreLabel, settingRowIds, type SettingRowCopy } from "./setting-row.ts"

  let {
    id,
    copy,
    scope,
    scopeTestId,
    error = null,
    layout = "stacked",
    control,
  }: {
    id: string
    copy: SettingRowCopy
    scope?: string
    scopeTestId?: string
    error?: string | null
    layout?: "inline" | "stacked"
    control: Snippet<[string]>
  } = $props()

  let expanded = $state(false)

  const ids = $derived(settingRowIds(id, error !== null))
  const details = $derived(copy.details ?? [])
  const hasDetails = $derived(details.length > 0)
</script>

<div class="setting-row" data-layout={layout} data-testid="setting-row-{id}">
  <div class="min-w-0">
    <div class="flex flex-wrap items-center gap-2">
      <label for={id} class="text-sm font-medium text-[var(--ellmgate-text)]">{copy.label}</label>
      {#if scope}
        <span class="badge badge-blue whitespace-nowrap" data-testid={scopeTestId}>{scope}</span>
      {/if}
    </div>
    <p class="setting-row-help">
      <span id={ids.help}>{copy.help}</span>
      {#if hasDetails}
        <button
          type="button"
          class="setting-row-more"
          aria-expanded={expanded}
          aria-controls={ids.details}
          onclick={() => { expanded = !expanded }}
        >{learnMoreLabel(expanded)}<span class="sr-only">{` about ${copy.label}`}</span></button>
      {/if}
    </p>
    {#if hasDetails}
      <div id={ids.details} class="setting-row-details" hidden={!expanded}>
        {#each details as line (line)}
          <p>{line}</p>
        {/each}
      </div>
    {/if}
  </div>
  <div class="setting-row-control">
    {@render control(ids.describedBy)}
    {#if error}
      <p id={ids.error} class="mt-1 text-xs text-[var(--ellmgate-error)]">{error}</p>
    {/if}
  </div>
</div>

<style>
  .setting-row {
    display: grid;
    gap: 0.75rem;
    padding: 1.125rem 1.25rem;
  }

  .setting-row + :global(.setting-row) {
    border-top: 1px solid var(--border);
  }

  .setting-row[data-layout="inline"] {
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: start;
    column-gap: 1.5rem;
  }

  .setting-row-help {
    margin-top: 0.25rem;
    max-width: 44rem;
    font-size: 0.8125rem;
    line-height: 1.25rem;
    color: var(--ellmgate-text-secondary);
  }

  .setting-row-more {
    border-radius: 0.25rem;
    font-weight: 500;
    color: var(--ellmgate-primary);
    text-underline-offset: 3px;
  }

  .setting-row-more:hover {
    text-decoration: underline;
  }

  .setting-row-more:focus-visible {
    outline: 2px solid var(--ring);
    outline-offset: 2px;
  }

  .setting-row-details {
    margin-top: 0.625rem;
    max-width: 44rem;
    padding: 0.125rem 0 0.125rem 0.75rem;
    border-left: 2px solid color-mix(in srgb, var(--ellmgate-primary) 40%, var(--border));
    font-size: 0.8125rem;
    line-height: 1.25rem;
    color: var(--ellmgate-text-secondary);
    animation: setting-row-reveal 160ms ease-out;
  }

  .setting-row-details:not([hidden]) {
    display: grid;
    gap: 0.375rem;
  }

  .setting-row-control {
    min-width: 0;
  }

  .setting-row[data-layout="inline"] .setting-row-control {
    padding-top: 0.125rem;
  }

  @keyframes setting-row-reveal {
    from {
      opacity: 0;
      transform: translateY(-2px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .setting-row-details {
      animation: none;
    }
  }
</style>
