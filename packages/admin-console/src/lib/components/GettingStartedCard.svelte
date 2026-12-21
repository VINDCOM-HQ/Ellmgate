<script lang="ts">
  import type { Component } from "svelte"
  import { ArrowRight, CheckCircle2, Circle } from "@lucide/svelte"
  import type { GettingStartedTask } from "#lib/getting-started/tasks.ts"

  let {
    task,
    icon: Icon,
  }: {
    task: GettingStartedTask
    icon: Component<{ class?: string }>
  } = $props()

  const complete = $derived(task.status === "complete")
</script>

<a
  href={task.href}
  class="group relative flex h-full flex-col overflow-hidden rounded-xl p-5 transition-all duration-200 glass-card gradient-border hover:shadow-md"
>
  <div class="flex items-start justify-between gap-3">
    <div class="flex min-w-0 flex-1 items-center gap-3">
      <div class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[color-mix(in_srgb,var(--ellmgate-primary)_10%,transparent)]">
        <Icon class="h-5 w-5 text-[var(--ellmgate-primary)]" />
      </div>
      <h3 class="min-w-0 text-sm font-semibold text-[var(--ellmgate-text)]">{task.title}</h3>
    </div>
    <span class="badge shrink-0 gap-1 px-2 text-[11px] {complete ? 'badge-green' : 'badge-gray'}">
      {#if complete}
        <CheckCircle2 class="h-3 w-3" aria-hidden="true" />
        Complete
      {:else}
        <Circle class="h-3 w-3" aria-hidden="true" />
        To do
      {/if}
    </span>
  </div>

  <div class="mt-3 flex-1">
    <p class="text-xs leading-relaxed text-[var(--ellmgate-text-secondary)]">{task.description}</p>
  </div>

  <div class="mt-4 flex items-center gap-1 text-xs font-medium text-[var(--ellmgate-primary)]">
    <span>{complete ? "Review" : "Get started"}</span>
    <ArrowRight class="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
  </div>
</a>
