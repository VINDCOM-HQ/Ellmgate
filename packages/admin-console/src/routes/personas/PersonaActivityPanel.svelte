<script lang="ts">
  import PersonaUsageCard from "./PersonaUsageCard.svelte"
  import TriggerResultsCard from "./TriggerResultsCard.svelte"
  import type { PersonaActivityView } from "#lib/personas/persona-activity-view.ts"

  let {
    name,
    usage,
    triggers,
  }: { name: string; usage: PersonaActivityView.Usage | null; triggers: PersonaActivityView.Triggers | null } = $props()
</script>

<div class="mx-auto w-full max-w-6xl space-y-6 pb-6" data-testid="persona-activity">
  <div>
    <h2 class="text-xl font-semibold">Activity</h2>
    <p class="text-sm text-[var(--muted-foreground)]">What <code>{name}</code> has done and cost. Read only.</p>
  </div>
  {#if usage}
    <PersonaUsageCard {usage} {name} />
  {/if}
  {#if triggers}
    <TriggerResultsCard {triggers} />
    <p class="text-xs text-[var(--muted-foreground)]">
      Improvement loop and lesson records are in the audit log:
      <a class="link-primary" href="/audit-log?activity=improvement_loop">Improvement loop</a>,
      <a class="link-primary" href="/audit-log?activity=lessons">Lessons</a>.
    </p>
  {/if}
</div>
