<script lang="ts">
  import { onMount } from "svelte"
  import { goto } from "$app/navigation"
  import { TriangleAlert } from "@lucide/svelte"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import ConfirmDialog from "#lib/components/ConfirmDialog.svelte"
  import EditionLimitNote from "#lib/components/edition/EditionLimitNote.svelte"
  import PausedBadge from "#lib/components/edition/PausedBadge.svelte"
  import { loadEditionLimit, pausedSet } from "#lib/edition-limit-client.ts"
  import type { EditionLimitUsage } from "#lib/edition-limits.ts"
  import FormerBuiltInNotice from "./FormerBuiltInNotice.svelte"

  let {
    editingId,
    name,
    formerBuiltIn,
    dirty = false,
    onchanged,
  }: {
    editingId: string | null
    name: string
    formerBuiltIn: boolean
    dirty?: boolean
    onchanged: () => void
  } = $props()

  let usage = $state<EditionLimitUsage | null>(null)
  let busy = $state(false)
  let confirmDelete = $state(false)
  const paused = $derived(editingId !== null && pausedSet(usage).has(editingId))

  onMount(async () => {
    usage = await loadEditionLimit(consoleFetch, "customPersonas")
  })

  async function send(init: RequestInit, failure: string): Promise<boolean> {
    if (!editingId) return false
    busy = true
    try {
      const response = await consoleFetch(`/api/v1/personas/${encodeURIComponent(editingId)}`, init)
      if (response.ok) return true
      const body = await response.json().catch(() => ({ error: failure }))
      addToast(errorMessageOf(body, failure), "error")
      return false
    } catch {
      addToast(failure, "error")
      return false
    } finally {
      busy = false
    }
  }

  async function keepAsCustom(newName: string) {
    const body = JSON.stringify({ name: newName })
    const kept = await send({ method: "PATCH", headers: { "Content-Type": "application/json" }, body }, "The persona could not be renamed.")
    if (!kept) return
    addToast(`Kept as the custom persona "${newName}".`)
    onchanged()
  }

  async function deleteCopy() {
    confirmDelete = false
    if (!(await send({ method: "DELETE" }, "The persona could not be deleted."))) return
    addToast("Persona deleted.")
    await goto("/personas")
  }
</script>

{#if editingId === null}
  <div class="mb-6"><EditionLimitNote {usage} /></div>
{/if}

{#if paused && usage?.limit != null}
  <div class="alert alert-warning mb-6" role="status" data-testid="persona-paused-notice">
    <TriangleAlert class="mt-0.5 h-4 w-4 shrink-0 text-[var(--ellmgate-warning)]" aria-hidden="true" />
    <div class="min-w-0 space-y-1">
      <PausedBadge resource="customPersonas" limit={usage.limit} />
      <p>
        No app receives this persona, its harness included, while the organisation has more custom personas than Community
        Edition allows. The oldest ones and any persona named as a default are kept. Remove another custom persona, or
        <a class="link-primary" href="/license#license-activation">activate Enterprise</a>, to send it again.
      </p>
    </div>
  </div>
{/if}

{#if formerBuiltIn && editingId !== null}
  <div class="mb-6">
    {#if dirty}<p class="mb-2 text-xs text-[var(--muted-foreground)]">Save or cancel your changes before you keep or delete this copy.</p>{/if}
    <FormerBuiltInNotice {name} busy={busy || dirty} onkeep={keepAsCustom} ondelete={() => { confirmDelete = true }} />
  </div>
{/if}

<ConfirmDialog
  bind:open={confirmDelete}
  title="Delete this copy"
  message={`Permanently delete the kept copy of "${name}"? Apps use the built-in ${name} agent from their next config sync. This cannot be undone.`}
  confirmLabel="Delete"
  onconfirm={deleteCopy}
/>
