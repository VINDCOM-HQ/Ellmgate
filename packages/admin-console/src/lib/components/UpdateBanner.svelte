<script lang="ts">
  import { Download, X } from "@lucide/svelte"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import type { UpdateNotice } from "#lib/update-notice.ts"

  let {
    updates = [],
    canDismiss = false,
  }: {
    updates: UpdateNotice[]
    canDismiss?: boolean
  } = $props()

  let dismissed = $state(new Set<string>())

  const visibleUpdates = $derived(
    updates.filter((u) => !dismissed.has(`${u.component}:${u.latestVersion}`)),
  )

  const LABELS: Record<UpdateNotice["component"], string> = {
    tui: "TUI CLI",
    admin_console: "Admin Console",
    gateway: "Gateway",
    web_ui: "Web UI",
  }

  async function dismiss(update: UpdateNotice) {
    if (!canDismiss) return
    const key = `${update.component}:${update.latestVersion}`
    try {
      const response = await consoleFetch("/api/v1/updates/dismissal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          component: update.component,
          version: update.latestVersion,
        }),
      })
      if (response.ok) {
        dismissed = new Set([...dismissed, key])
      } else {
        addToast("The update notice could not be dismissed.", "error")
      }
    } catch {
      addToast("The update notice could not be dismissed.", "error")
    }
  }
</script>

{#each visibleUpdates as update (update.component + ":" + update.latestVersion)}
  <div
    class="alert alert-warning items-center gap-2 rounded-none border-x-0 border-t-0 px-8 py-2.5"
    role="status"
  >
    <Download class="h-4 w-4 shrink-0" aria-hidden="true" />
    <p class="min-w-0 flex-1">
      <strong>{LABELS[update.component]}</strong> v{update.latestVersion} is available.
      {#if update.currentVersion === null && update.component !== "tui"}
        Installed version unknown.
      {/if}
      {#if update.releaseUrl}
        <a
          href={update.releaseUrl}
          target="_blank"
          rel="noopener noreferrer"
          class="underline underline-offset-2 hover:text-[var(--ellmgate-text)]"
        >
          View release
        </a>
      {/if}
    </p>
    {#if canDismiss}
      <button
        type="button"
        onclick={() => dismiss(update)}
        class="shrink-0 rounded p-1 text-[var(--ellmgate-text-secondary)] transition-colors hover:bg-[color-mix(in_srgb,var(--ellmgate-warning)_18%,transparent)] hover:text-[var(--ellmgate-text)]"
        aria-label="Dismiss update notification for everyone"
        title="Dismiss for everyone in this deployment"
      >
        <X class="h-4 w-4" aria-hidden="true" />
      </button>
    {/if}
  </div>
{/each}
