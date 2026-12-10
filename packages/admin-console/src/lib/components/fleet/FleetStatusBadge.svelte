<script lang="ts">
  import type { FleetTone } from "#lib/agent-fleet-view.ts"

  let { label, tone, description = "" }: { label: string; tone: FleetTone; description?: string } = $props()
</script>

<span class="badge badge-{tone} gap-1.5 whitespace-nowrap" title={description || undefined}>
  <span class="status-dot" data-tone={tone} aria-hidden="true"></span>
  {label}
</span>
