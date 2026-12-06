<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { ShieldAlert } from "@lucide/svelte"
  import { refreshAll } from "$app/navigation"

  let { expiresAt, active }: { expiresAt: string | null; active: boolean } = $props()

  let now = $state(Date.now())
  let disarming = $state(false)

  $effect(() => {
    if (!active) return
    const id = setInterval(() => {
      now = Date.now()
    }, 1000)
    return () => clearInterval(id)
  })

  const remainingMs = $derived(expiresAt ? Math.max(0, Date.parse(expiresAt) - now) : 0)
  const visible = $derived(active && remainingMs > 0)
  const countdown = $derived.by(() => {
    const total = Math.ceil(remainingMs / 1000)
    const minutes = Math.floor(total / 60)
    const seconds = total % 60
    return `${minutes}:${String(seconds).padStart(2, "0")}`
  })

  async function disarm() {
    disarming = true
    try {
      await consoleFetch("/api/v1/admin/rls-bypass", { method: "DELETE" })
      await refreshAll()
    } finally {
      disarming = false
    }
  }
</script>

{#if visible}
  <div
    class="mx-6 mt-2 flex flex-col gap-3 rounded-lg border border-red-400 bg-red-50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between dark:border-red-500/50 dark:bg-red-900/25"
    role="alert"
  >
    <div class="flex items-start gap-2 text-sm text-red-900 dark:text-red-100">
      <ShieldAlert class="mt-0.5 h-4 w-4 shrink-0" />
      <span>
        <strong>RLS break-glass is active.</strong> Row-level security is bypassed for your session — reads and writes
        are not filtered by row-level access policies. Auto-expires in <span class="font-mono font-semibold">{countdown}</span>.
      </span>
    </div>
    <button
      type="button"
      class="btn-secondary shrink-0"
      onclick={disarm}
      disabled={disarming}
    >
      {disarming ? "Ending…" : "End now"}
    </button>
  </div>
{/if}
