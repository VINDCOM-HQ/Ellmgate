<script lang="ts">
  import { onMount } from "svelte"
  import { afterNavigate } from "$app/navigation"
  import { page } from "$app/state"
  import {
    ArrowRight,
    Bot,
    CircleCheck,
    Cpu,
    FileCheck,
    Key,
    ListChecks,
    Monitor,
    Plug,
    Shield,
    Wand2,
  } from "@lucide/svelte"
  import type { Component } from "svelte"
  import EmptyState from "#lib/components/EmptyState.svelte"
  import GettingStartedCard from "#lib/components/GettingStartedCard.svelte"
  import GettingStartedProgressIndicator from "#lib/components/GettingStartedProgressIndicator.svelte"
  import GatewayReachabilityNotice from "#lib/components/GatewayReachabilityNotice.svelte"
  import type { GettingStartedResponse, GettingStartedTask } from "#lib/getting-started/tasks.ts"
  import { getGettingStartedUiState } from "#lib/stores/getting-started-ui.svelte.ts"
  import {
    GETTING_STARTED_CHANGED_EVENT,
    checklistOpensOnArrival,
    fetchGettingStartedStatus,
    gettingStartedChangedAt,
    recentGettingStartedStatusRequest,
    type GettingStartedStatusRequest,
  } from "#lib/getting-started/events.ts"

  const TASK_ICONS: Record<string, Component<{ class?: string }>> = {
    "community-license": Key,
    models: Cpu,
    personas: Wand2,
    roles: Shield,
    policies: FileCheck,
    agents: Monitor,
    "console-assistant": Bot,
    mcp: Plug,
  }

  let gettingStarted = $state<GettingStartedResponse["data"]>(page.data.gettingStarted)
  let loading = $state(false)

  const ui = getGettingStartedUiState()
  const displayName = $derived(page.data.user?.displayName?.trim() || "there")
  const activationTask = $derived(gettingStarted.tasks.find((t) => t.id === "community-license"))
  const otherTasks = $derived(gettingStarted.tasks.filter((t) => t.id !== "community-license"))

  async function refreshStatus(request: GettingStartedStatusRequest): Promise<void> {
    loading = true
    try {
      const status = await fetchGettingStartedStatus(request)
      if (status) gettingStarted = status
    } finally {
      loading = false
    }
  }

  afterNavigate(() => {
    void (async () => {
      await refreshStatus(recentGettingStartedStatusRequest())
      if (checklistOpensOnArrival(gettingStarted)) {
        ui.openChecklistModal()
      }
    })()
  })

  onMount(() => {
    const onGettingStartedChanged = (event: Event) => {
      void refreshStatus({ notBefore: gettingStartedChangedAt(event) })
    }
    window.addEventListener(GETTING_STARTED_CHANGED_EVENT, onGettingStartedChanged)
    return () => {
      window.removeEventListener(GETTING_STARTED_CHANGED_EVENT, onGettingStartedChanged)
    }
  })

  function iconForTask(task: GettingStartedTask): Component<{ class?: string }> {
    return TASK_ICONS[task.id] ?? ListChecks
  }
</script>

<svelte:head>
  <title>Getting Started - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-8">
  <GatewayReachabilityNotice />
  <div class="flex flex-wrap items-start justify-between gap-4">
    <div>
      <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">Getting started with Ellmgate</h1>
      <p class="mt-1 max-w-2xl text-sm text-[var(--ellmgate-text-secondary)]">
        Hi {displayName}, complete these steps to configure your governed AI platform. Progress updates automatically
        when you add models, personas, connect agents, and configure the console assistant.
      </p>
    </div>
    <div class="flex flex-wrap items-center gap-2">
      <button type="button" class="btn-secondary" onclick={() => { ui.openChecklistModal() }}>
        <ListChecks class="h-4 w-4" />
        View setup checklist
      </button>
      {#if gettingStarted.setupComplete}
        <a href="/" class="btn-primary">Go to dashboard</a>
      {/if}
    </div>
  </div>

  {#if gettingStarted.summary.requiredTotal > 0}
    <GettingStartedProgressIndicator summary={gettingStarted.summary} {loading} />
  {/if}

  {#if activationTask}
    {@const activated = activationTask.status === "complete"}
    <a
      href={activationTask.href}
      class="group block rounded-xl border-2 p-5 transition hover:shadow-md {activated
        ? 'border-emerald-300 bg-emerald-50 dark:border-emerald-700/50 dark:bg-emerald-900/20'
        : 'border-blue-300 bg-blue-50 dark:border-blue-700/50 dark:bg-blue-900/20'}"
    >
      <div class="flex items-start gap-4">
        <div
          class="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-white {activated
            ? 'bg-emerald-600'
            : 'bg-blue-600'}"
        >
          {#if activated}
            <CircleCheck class="h-6 w-6" />
          {:else}
            <Key class="h-6 w-6" />
          {/if}
        </div>
        <div class="min-w-0 flex-1">
          <span
            class="text-[11px] font-semibold uppercase tracking-wide {activated
              ? 'text-emerald-700 dark:text-emerald-300'
              : 'text-blue-700 dark:text-blue-300'}"
          >
            {activated ? "Activated" : "Required first"}
          </span>
          <h2 class="mt-0.5 text-lg font-semibold text-[var(--ellmgate-text)]">
            {activated ? "Deployment activated" : activationTask.title}
          </h2>
          <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">
            {activated
              ? "Your deployment is activated. Agents, the gateway, and the console assistant are enabled."
              : "Activate a Community (free) or Enterprise licence to unlock everything below. Without it, agents and the gateway stay disabled."}
          </p>
        </div>
        {#if !activated}
          <span
            class="hidden shrink-0 items-center gap-1.5 self-center rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white sm:inline-flex"
          >
            Activate now
            <ArrowRight class="h-4 w-4" />
          </span>
        {/if}
      </div>
    </a>
  {/if}

  {#if gettingStarted.tasks.length === 0}
    <div class="card">
      <EmptyState
        icon={ListChecks}
        title="No setup steps need you"
        message="Each step is shown only to people whose role lets them carry it out. An administrator completes the rest of the setup."
      />
    </div>
  {:else}
    <div class="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
      {#each otherTasks as task (task.id)}
        <GettingStartedCard {task} icon={iconForTask(task)} />
      {/each}
    </div>
  {/if}
</div>
