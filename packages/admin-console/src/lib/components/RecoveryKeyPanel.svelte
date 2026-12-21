<script lang="ts">
  import SettingsNotice from "#lib/components/settings/SettingsNotice.svelte"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { onMount, type ComponentProps } from "svelte"
  import { page } from "$app/state"
  import { LifeBuoy } from "@lucide/svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import RecoveryKeySheet from "#lib/components/RecoveryKeySheet.svelte"
  import { RecoveryKeyPanelView } from "#lib/recovery-key-panel.ts"

  type Status = RecoveryKeyPanelView.Status

  let status = $state<Status | null>(null)
  let hidden = $state(false)
  let password = $state("")
  let busy = $state(false)
  let proofText = $state<string | null>(null)
  let sheet = $state<ComponentProps<typeof RecoveryKeySheet>["sheet"] | null>(null)

  const action = $derived(RecoveryKeyPanelView.actionFor(status, page.data.isOwner === true))

  onMount(load)

  async function load() {
    try {
      const res = await consoleFetch("/api/v1/settings/recovery-key")
      if (res.status === 403) {
        hidden = true
        return
      }
      if (!res.ok) throw new Error("request failed")
      status = (await res.json()).data as Status
    } catch {
      addToast("Failed to load the recovery key status.", "error")
    }
  }

  async function submit(path: string, body: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    busy = true
    try {
      const res = await consoleFetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(RecoveryKeyPanelView.steppedUpBody(body, password)),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        addToast(RecoveryKeyPanelView.refusalMessage(data), "error")
        return null
      }
      return data?.data ?? null
    } catch {
      addToast(RecoveryKeyPanelView.FAILED_MESSAGE, "error")
      return null
    } finally {
      password = ""
      busy = false
    }
  }

  async function generate() {
    if (action !== "generate") return
    const data = await submit("/api/v1/settings/recovery-key", {})
    if (data?.sheet) sheet = data.sheet as typeof sheet
    await load()
  }

  async function chooseProof(event: Event) {
    const file = (event.currentTarget as HTMLInputElement).files?.[0]
    proofText = file && file.size <= 16_384 ? await file.text() : null
  }

  async function rotate() {
    if (action !== "rotate") return
    let rotation: unknown
    try {
      rotation = JSON.parse(proofText ?? "").rotation
    } catch {
      addToast("The rotation proof file is not valid.", "error")
      return
    }
    const data = await submit("/api/v1/settings/recovery-key/rotations", { rotation })
    if (data) {
      addToast("Recovery key rotated. Devices pick up the new key on their next configuration refresh.")
      proofText = null
    }
    await load()
  }
</script>

{#if !hidden}
  <div class="card p-5 space-y-4">
    <div class="flex items-start gap-3.5">
      <LifeBuoy class="mt-0.5 h-[1.125rem] w-[1.125rem] shrink-0 text-[var(--primary)]" aria-hidden="true" />
      <div>
        <h3 class="text-sm font-medium text-[var(--foreground)]">Deployment recovery key</h3>
        <p class="mt-1 max-w-[44rem] text-[0.8125rem] leading-5 text-[var(--muted-foreground)]">
          An offline key that lets a rebuilt console prove it is this deployment, so enrolled devices keep working.
          Without it, rebuilding the console means re-enrolling every device.
        </p>
      </div>
    </div>

    {#if sheet}
      <RecoveryKeySheet {sheet} confirmLabel="Done" onConfirmed={() => { sheet = null }} />
    {:else if status && !status.configured}
      <SettingsNotice tone="error" role="status">No recovery key is configured for this deployment.</SettingsNotice>
      {#if action === "generate"}
        <label class="block text-sm">
          <span class="text-[var(--muted-foreground)]">Password (local accounts; SSO accounts must have signed in within the last five minutes)</span>
          <input class="input-field mt-1 w-full max-w-md" type="password" autocomplete="current-password" bind:value={password} />
        </label>
        <button class="btn-primary" onclick={generate} disabled={busy}>Generate recovery key</button>
      {:else}
        <p class="text-xs text-[var(--muted-foreground)]">Only the deployment owner can generate the recovery key.</p>
      {/if}
    {:else if status && status.configured}
      <dl class="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
        <dt class="text-[var(--muted-foreground)]">Key ID</dt>
        <dd class="font-mono">{status.kid}</dd>
        <dt class="text-[var(--muted-foreground)]">Origin</dt>
        <dd>{status.source}</dd>
        <dt class="text-[var(--muted-foreground)]">Last changed</dt>
        <dd>{new Date(status.updatedAt).toLocaleString()}</dd>
      </dl>
      <p class="text-xs text-[var(--muted-foreground)]">
        Replacing the key needs a rotation proof signed offline with the current key (<code class="font-mono">recovery-key-tool rotate</code>).
        If the current key is lost it cannot be replaced; a future rebuild then requires re-enrolling the fleet.
      </p>
      {#if action === "rotate"}
        <input type="file" accept="application/json" aria-label="Rotation proof file" class="proof-file" onchange={chooseProof} />
        <label class="block text-sm">
          <span class="text-[var(--muted-foreground)]">Password (local accounts)</span>
          <input class="input-field mt-1 w-full max-w-md" type="password" autocomplete="current-password" bind:value={password} />
        </label>
        <button class="btn-secondary" onclick={rotate} disabled={busy || !proofText}>Apply rotation proof</button>
      {:else}
        <p class="text-xs text-[var(--muted-foreground)]">Only the deployment owner can rotate the recovery key.</p>
      {/if}
    {/if}
  </div>
{/if}

<style>
  .proof-file {
    display: block;
    font-size: 0.875rem;
    color: var(--ellmgate-text-secondary);
  }

  .proof-file::file-selector-button {
    margin-right: 0.75rem;
    border-radius: 0.5rem;
    border: 1px solid var(--border);
    background: var(--card);
    padding: 0.375rem 0.875rem;
    font-size: 0.875rem;
    font-weight: 500;
    color: var(--ellmgate-text);
    cursor: pointer;
  }

  .proof-file:focus-visible {
    outline: 2px solid var(--ring);
    outline-offset: 2px;
    border-radius: 0.5rem;
  }
</style>
