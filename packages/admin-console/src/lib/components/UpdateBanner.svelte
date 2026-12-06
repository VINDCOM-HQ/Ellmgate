<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  interface UpdateInfo {
    component: "tui" | "admin_console"
    currentVersion: string | null
    latestVersion: string
    releaseUrl: string
  }

  let {
    updates = [],
    canDismiss = false,
  }: {
    updates: UpdateInfo[]
    canDismiss?: boolean
  } = $props()

  let dismissed = $state(new Set<string>())

  const visibleUpdates = $derived(
    updates.filter((u) => !dismissed.has(`${u.component}:${u.latestVersion}`)),
  )

  const LABELS: Record<string, string> = {
    tui: "TUI CLI",
    admin_console: "Admin Console",
  }

  async function dismiss(update: UpdateInfo) {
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
    class="flex items-center justify-between gap-4 border-b border-amber-200 dark:border-amber-800/50 bg-amber-50 dark:bg-amber-950/30 px-8 py-2.5 text-sm"
    role="status"
  >
    <div class="flex items-center gap-2 text-amber-800 dark:text-amber-200">
      <svg
        class="h-4 w-4 shrink-0"
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        stroke-width="2"
      >
        <path
          stroke-linecap="round"
          stroke-linejoin="round"
          d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
        />
      </svg>
      <span>
        <strong>{LABELS[update.component] ?? update.component}</strong> v{update.latestVersion} is available.
        {#if update.releaseUrl}
          <a
            href={update.releaseUrl}
            target="_blank"
            rel="noopener noreferrer"
            class="underline underline-offset-2 hover:text-amber-900 dark:hover:text-amber-100"
          >
            View release
          </a>
        {/if}
      </span>
    </div>
    {#if canDismiss}
    <button
      type="button"
      onclick={() => dismiss(update)}
      class="shrink-0 rounded p-1 text-amber-600 hover:bg-amber-100 hover:text-amber-800 dark:text-amber-400 dark:hover:bg-amber-900/50 dark:hover:text-amber-200 transition-colors"
      aria-label="Dismiss update notification for everyone"
      title="Dismiss for everyone in this deployment"
    >
      <svg class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
        <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
      </svg>
    </button>
    {/if}
  </div>
{/each}
