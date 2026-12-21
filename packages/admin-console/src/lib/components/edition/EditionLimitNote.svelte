<script lang="ts">
  import { ACTIVATE_ENTERPRISE_LABEL, LICENSE_ACTIVATION_HREF, editionLimitView, type EditionLimitUsage } from "#lib/edition-limits.ts"

  let { usage }: { usage: EditionLimitUsage | null } = $props()

  const view = $derived(editionLimitView(usage))
</script>

{#if view.usage}
  <p class="text-xs text-[var(--ellmgate-text-secondary)]" data-testid="edition-limit-note">
    <span class="tabular-nums font-medium text-[var(--ellmgate-text)]" data-testid="edition-limit-usage">{view.usage}</span>
    {#if view.lockedLine}
      <span>{view.lockedLine}</span>
      <a href={LICENSE_ACTIVATION_HREF} class="font-medium text-[var(--primary)] underline-offset-2 hover:underline focus-visible:underline">{ACTIVATE_ENTERPRISE_LABEL}</a>
    {/if}
  </p>
{/if}
