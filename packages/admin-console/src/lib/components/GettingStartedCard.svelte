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
      <div class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-slate-100 dark:bg-slate-700/50">
        <Icon class="h-5 w-5 text-[var(--ellmgate-primary)]" />
      </div>
      <h3 class="min-w-0 text-sm font-semibold text-[var(--ellmgate-text)]">{task.title}</h3>
    </div>
    <span
      class="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium {complete
        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
        : 'bg-slate-100 text-slate-600 dark:bg-slate-700/60 dark:text-slate-300'}"
    >
      {#if complete}
        <CheckCircle2 class="h-3 w-3" />
        Complete
      {:else}
        <Circle class="h-3 w-3" />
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
