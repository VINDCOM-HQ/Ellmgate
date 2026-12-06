<script lang="ts">
  import { CheckCircle2, Circle } from "@lucide/svelte"
  import type { GettingStartedSummary, GettingStartedTask } from "#lib/getting-started/tasks.ts"
  import Sheet from "./Sheet.svelte"

  let {
    open = $bindable(false),
    tasks = [],
    summary,
    setupComplete = false,
    onDismiss,
    onContinue,
  }: {
    open?: boolean
    tasks?: GettingStartedTask[]
    summary: GettingStartedSummary | null
    setupComplete?: boolean
    onDismiss?: () => void
    onContinue?: () => void
  } = $props()

  const requiredTasks = $derived(tasks.filter((task) => task.required))
  const optionalTasks = $derived(tasks.filter((task) => !task.required))
  const progressPercent = $derived(
    summary && summary.requiredTotal > 0
      ? Math.round((summary.requiredComplete / summary.requiredTotal) * 100)
      : 0,
  )
  const description = $derived(
    summary
      ? `${summary.requiredComplete} of ${summary.requiredTotal} required tasks complete`
      : "Loading setup progress…",
  )

  function handleDismiss(): void {
    onDismiss?.()
    open = false
  }

  function handleContinue(): void {
    onContinue?.()
    open = false
  }
</script>

<Sheet bind:open title="Setup checklist" {description} width="lg">
  {#snippet content()}
    <div class="px-6 py-4 space-y-6">
      {#if summary && summary.requiredTotal > 0}
        <div class="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-700/60">
          <div
            class="h-full rounded-full bg-[var(--ellmgate-primary)] transition-all duration-300"
            style="width: {progressPercent}%"
          ></div>
        </div>
      {/if}

      {#if requiredTasks.length > 0}
        <section>
          <h3 class="mb-3 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">
            Required
          </h3>
          <ul class="space-y-3">
            {#each requiredTasks as task (task.id)}
              {@render taskRow(task)}
            {/each}
          </ul>
        </section>
      {/if}

      {#if optionalTasks.length > 0}
        <section>
          <h3 class="mb-3 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">
            Optional
          </h3>
          <ul class="space-y-3">
            {#each optionalTasks as task (task.id)}
              {@render taskRow(task)}
            {/each}
          </ul>
        </section>
      {/if}
    </div>
  {/snippet}

  {#snippet footer()}
    <div class="flex flex-wrap items-center justify-end gap-3 px-6 py-4">
      <button type="button" class="btn-ghost" onclick={handleDismiss}>Remind me later</button>
      {#if setupComplete}
        <a href="/" class="btn-primary inline-flex items-center justify-center" onclick={handleContinue}>
          Continue to dashboard
        </a>
      {:else}
        <button type="button" class="btn-secondary" disabled>Continue to dashboard</button>
      {/if}
    </div>
  {/snippet}
</Sheet>

{#snippet taskRow(task: GettingStartedTask)}
  <li class="rounded-lg border border-slate-200 p-3 dark:border-slate-700/80">
    <div class="flex items-start gap-3">
      <span class="mt-0.5 shrink-0" aria-hidden="true">
        {#if task.status === "complete"}
          <CheckCircle2 class="h-5 w-5 text-emerald-500" />
        {:else}
          <Circle class="h-5 w-5 text-[var(--ellmgate-text-secondary)]" />
        {/if}
      </span>
      <div class="min-w-0 flex-1">
        <p class="text-sm font-medium text-[var(--ellmgate-text)]">{task.title}</p>
        <p class="mt-0.5 text-xs text-[var(--ellmgate-text-secondary)]">{task.description}</p>
        <a
          href={task.href}
          class="mt-2 inline-flex text-xs font-medium text-[var(--ellmgate-primary)] hover:underline"
          onclick={() => {
            open = false
          }}
        >
          Go to task →
        </a>
      </div>
    </div>
  </li>
{/snippet}
