<script lang="ts">
  import { PAUSED_BADGE, pausedLabel, pausedReason, type LimitedResource } from "#lib/edition-limits.ts"

  let { resource, limit }: { resource: LimitedResource; limit: number } = $props()

  const reason = $derived(pausedReason(resource, limit))
</script>

<span class="inline-flex flex-wrap items-center gap-x-2 gap-y-1" title={pausedLabel(resource, limit)} data-testid="edition-limit-paused">
  <span class="badge badge-amber gap-1.5"><span class="status-dot" data-tone="amber" aria-hidden="true"></span>{PAUSED_BADGE}<span class="sr-only">:</span></span>
  <span class="text-xs text-[var(--ellmgate-text-secondary)]">{reason}</span>
</span>
