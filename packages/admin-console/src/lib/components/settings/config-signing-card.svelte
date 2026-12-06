<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { onMount } from "svelte"
  import { Copy } from "@lucide/svelte"
  import PanelSkeleton from "#lib/components/PanelSkeleton.svelte"
  import ConfirmDialog from "#lib/components/ConfirmDialog.svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"

  type SigningKey = {
    kid: string
    publicKey: string
    status: "active" | "next" | "retired"
    createdAt: string
    activatedAt: string | null
    retiredAt: string | null
    endorsedBy: string | null
  }

  let keys = $state<SigningKey[]>([])
  let loading = $state(true)
  let busy = $state(false)
  let errorMessage = $state("")
  let confirmPromote = $state(false)

  const active = $derived(keys.find((key) => key.status === "active"))
  const next = $derived(keys.find((key) => key.status === "next"))
  const retired = $derived(keys.filter((key) => key.status === "retired").slice(0, 3))

  async function load() {
    try {
      const response = await consoleFetch("/api/v1/settings/config-signing-key")
      if (!response.ok) throw new Error(`Could not load the signing keys (${response.status})`)
      const body = await response.json()
      keys = body.data ?? []
      errorMessage = ""
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : "Could not load the signing keys"
    } finally {
      loading = false
    }
  }

  onMount(load)

  async function rotate(action: "prepare" | "promote") {
    busy = true
    try {
      const step = action === "prepare" ? "rotations" : "promotions"
      const response = await consoleFetch(`/api/v1/settings/config-signing-key/${step}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      })
      if (!response.ok) throw new Error(`Rotation failed (${response.status})`)
      const body = await response.json()
      keys = body.data ?? []
      addToast(action === "prepare" ? "Next signing key prepared." : "Next signing key promoted.")
    } catch (error) {
      addToast(error instanceof Error ? error.message : "Rotation failed", "error")
    } finally {
      busy = false
    }
  }

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value)
      addToast("Copied to clipboard.")
    } catch {
      addToast("Could not copy to the clipboard.", "error")
    }
  }

  function pinValue(key: SigningKey): string {
    return `${key.kid}:${key.publicKey}`
  }

  function formatDate(value: string | null): string {
    return value ? new Date(value).toLocaleString() : "Not yet"
  }
</script>

{#if loading}
  <PanelSkeleton />
{:else}
  <div class="card p-6 space-y-6">
    <div>
      <h2 class="text-lg font-semibold text-[var(--ellmgate-text)]">Config signing</h2>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">
        Agents verify every configuration response with this Ed25519 key. Devices pin it on first trusted enrolment, so
        rotate in two steps: prepare the next key, wait until devices have checked in, then promote it.
      </p>
    </div>

    {#if errorMessage}
      <p class="text-sm text-[var(--ellmgate-error)]" role="alert">{errorMessage}</p>
    {/if}

    {#each [active, next].filter((key) => key !== undefined) as key (key.kid)}
      <div class="space-y-2 rounded-lg border border-[var(--ellmgate-border)] p-4">
        <div class="flex items-center justify-between gap-3">
          <div>
            <p class="text-sm font-medium text-[var(--ellmgate-text)]">
              {key.status === "active" ? "Active key" : "Next key (announced)"}
            </p>
            <p class="font-mono text-xs text-[var(--ellmgate-text-secondary)]">{key.kid}</p>
          </div>
          <button type="button" class="icon-btn" aria-label="Copy pin value" title="Copy pin value" onclick={() => copy(pinValue(key))}>
            <Copy class="h-4 w-4" />
          </button>
        </div>
        <p class="break-all font-mono text-xs text-[var(--ellmgate-text-secondary)]">{key.publicKey}</p>
        <p class="text-xs text-[var(--ellmgate-text-secondary)]">
          Created {formatDate(key.createdAt)}{key.status === "active" ? ` · active since ${formatDate(key.activatedAt)}` : ""}
        </p>
      </div>
    {/each}

    {#if retired.length > 0}
      <div class="space-y-1">
        <p class="text-sm font-medium text-[var(--ellmgate-text)]">Recently retired</p>
        {#each retired as key (key.kid)}
          <p class="font-mono text-xs text-[var(--ellmgate-text-secondary)]">{key.kid} · retired {formatDate(key.retiredAt)}</p>
        {/each}
      </div>
    {/if}

    <div class="flex flex-wrap gap-3">
      <button type="button" class="btn-secondary" disabled={busy || next !== undefined} onclick={() => rotate("prepare")}>
        Prepare next key
      </button>
      <button type="button" class="btn-primary" disabled={busy || next === undefined} onclick={() => (confirmPromote = true)}>
        Promote next key
      </button>
    </div>
  </div>
{/if}

<ConfirmDialog
  bind:open={confirmPromote}
  title="Promote the next signing key?"
  message="Agents that have checked in since the key was prepared, or that can follow the endorsement chain, keep working. Devices offline for longer than four rotations must be re-enrolled."
  confirmLabel="Promote"
  variant="neutral"
  onconfirm={() => rotate("promote")}
/>
