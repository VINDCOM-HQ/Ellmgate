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
      class="group block rounded-xl border p-5 transition hover:shadow-md {activated
        ? 'border-[color-mix(in_srgb,var(--ellmgate-success)_35%,transparent)] bg-[color-mix(in_srgb,var(--ellmgate-success)_9%,var(--ellmgate-surface))]'
        : 'border-[color-mix(in_srgb,var(--ellmgate-info)_35%,transparent)] bg-[color-mix(in_srgb,var(--ellmgate-info)_9%,var(--ellmgate-surface))]'}"
    >
      <div class="flex items-start gap-4">
        <div
          class="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg {activated
            ? 'bg-[color-mix(in_srgb,var(--ellmgate-success)_16%,transparent)] text-[var(--ellmgate-success)]'
            : 'bg-[color-mix(in_srgb,var(--ellmgate-info)_16%,transparent)] text-[var(--ellmgate-info)]'}"
        >
          {#if activated}
            <CircleCheck class="h-6 w-6" />
          {:else}
            <Key class="h-6 w-6" />
          {/if}
        </div>
        <div class="min-w-0 flex-1">
          <span class="badge text-[11px] font-semibold uppercase tracking-wide {activated ? 'badge-green' : 'badge-blue'}">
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
            class="btn-primary hidden shrink-0 items-center gap-1.5 self-center sm:inline-flex"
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
