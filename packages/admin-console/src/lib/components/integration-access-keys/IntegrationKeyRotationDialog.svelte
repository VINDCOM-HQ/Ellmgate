<script lang="ts">
  import { onMount } from "svelte"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { createKeyRotation, type RotationState } from "#lib/integration-key-rotation.ts"

  let { keyId, label, onclose, onrotated }: { keyId: string; label: string; onclose: () => void; onrotated: () => void } = $props()
  let dialog: HTMLDialogElement
  let overlapSeconds = $state(1800)
  let copied = $state(false)
  let copyError = $state("")
  let rotationState = $state<RotationState>({ pending: false, token: null, error: "", closed: false })
  const rotation = createKeyRotation(
    (overlap) => consoleFetch(`/api/v1/integration-access-keys/${keyId}/rotations`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ overlapSeconds: overlap }) }),
    (next) => { rotationState = next },
  )
  onMount(() => {
    dialog.showModal()
  })
  function close() {
    if (!rotation.close()) return
    dialog.close()
    onclose()
  }
  async function confirm() {
    if (await rotation.confirm(overlapSeconds)) onrotated()
  }
  async function copy() {
    if (!rotationState.token) return
    try {
      await navigator.clipboard.writeText(rotationState.token)
      copied = true
      copyError = ""
    } catch {
      copyError = "Select and copy the key below; clipboard access is unavailable."
    }
  }
</script>

<dialog bind:this={dialog} class="fixed inset-0 m-auto w-[calc(100%_-_2rem)] max-w-md max-h-[calc(100dvh_-_2rem)] overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--card)] p-6 text-[var(--foreground)] shadow-xl" aria-labelledby="rotation-title" aria-describedby="rotation-description" oncancel={(event) => { event.preventDefault(); close() }}>
  <div class="space-y-4">
    <h2 id="rotation-title" class="text-lg font-semibold">{rotationState.token ? "Key rotated" : "Rotate key?"}</h2>
    {#if rotationState.token}
      <p id="rotation-description" class="text-sm">Copy the new key for <strong>{label}</strong>. It will not be shown again.</p>
      <p class="text-sm text-[var(--muted-foreground)]">{overlapSeconds === 0 ? "The previous secret is no longer valid." : "Update the application before the previous secret's grace period ends."}</p>
      <code class="block select-all break-all rounded-lg border border-[var(--border)] bg-[var(--muted)] p-3 text-xs">{rotationState.token}</code>
      {#if copyError}<p role="alert" class="text-sm text-[var(--destructive)]">{copyError}</p>{/if}
      <div class="flex justify-end gap-3">
        <button type="button" class="btn-secondary" onclick={copy}>{copied ? "Copied" : "Copy key"}</button>
        <button type="button" class="btn-primary" onclick={close}>Done</button>
      </div>
    {:else}
      <p id="rotation-description" class="text-sm">Do you want to rotate the key for <strong>{label}</strong>? Permissions, limits and usage attribution stay the same.</p>
      <div class="space-y-1">
        <label for="rotation-overlap" class="text-sm font-medium">Keep the previous secret valid for</label>
        <select id="rotation-overlap" class="select-field" bind:value={overlapSeconds} disabled={rotationState.pending} aria-describedby="rotation-consequence">
          <option value={0}>No overlap — replace immediately</option>
          <option value={1800}>30 minutes</option>
          <option value={3600}>1 hour</option>
          <option value={86400}>24 hours</option>
        </select>
      </div>
      <p id="rotation-consequence" class="text-sm text-[var(--muted-foreground)]">{overlapSeconds === 0 ? "The previous secret stops working immediately, including any existing overlap." : "Update the application before this grace period ends. Another overlap rotation is refused while an earlier overlap is active."} Revoking the key disables both secrets.</p>
      {#if rotationState.error}<p role="alert" class="text-sm text-[var(--destructive)]">{rotationState.error}</p>{/if}
      <div class="flex justify-end gap-3">
        <button type="button" class="btn-ghost" disabled={rotationState.pending} onclick={close}>Cancel</button>
        <button type="button" class="btn-primary" disabled={rotationState.pending} onclick={confirm}>{rotationState.pending ? "Rotating…" : "Rotate key"}</button>
      </div>
    {/if}
  </div>
</dialog>

<style>
  dialog::backdrop {
    background: var(--scrim, rgb(0 0 0 / 50%));
    backdrop-filter: blur(4px);
  }
</style>
