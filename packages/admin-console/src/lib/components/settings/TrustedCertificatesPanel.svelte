<script lang="ts">
  import SettingsNotice from "#lib/components/settings/SettingsNotice.svelte"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { onMount } from "svelte"
  import PanelSkeleton from "#lib/components/PanelSkeleton.svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import type { TrustedCa } from "@vindcom/platform-core/schemas/trusted-ca"
  import { addCertificate, rejectionMessage, removeCertificate } from "#lib/trusted-ca-form.ts"

  const LOAD_FAILED = "Could not load the trusted certificate authorities."
  const SAVE_FAILED = "Could not save the trusted certificate authorities."
  const FORBIDDEN = "Only administrators can view or change trusted certificate authorities."

  let settings = $state<TrustedCa.Settings | null>(null)
  let pending = $state<readonly string[]>([])
  let paste = $state("")
  let loading = $state(true)
  let saving = $state(false)
  let errorMessage = $state("")

  const saved = $derived(new Map((settings?.certificates ?? []).map((entry) => [entry.pem, entry])))
  const changed = $derived(
    JSON.stringify(pending) !== JSON.stringify((settings?.certificates ?? []).map((entry) => entry.pem)),
  )

  function statusMessage(status: number, body: unknown, fallback: string): string {
    if (status === 401 || status === 403) return FORBIDDEN
    if (status === 400) {
      return rejectionMessage(body) ?? "Check the certificates: each must be a current PEM certificate authority."
    }
    return fallback
  }

  function adopt(next: TrustedCa.Settings) {
    settings = next
    pending = next.certificates.map((entry) => entry.pem)
  }

  onMount(async () => {
    try {
      const response = await consoleFetch("/api/v1/settings/trusted-certificates")
      const body = await response.json()
      if (!response.ok) throw new Error(statusMessage(response.status, body, LOAD_FAILED))
      adopt(body.data)
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : LOAD_FAILED
    } finally {
      loading = false
    }
  })

  function add() {
    const result = addCertificate(pending, paste)
    if (!result.ok) {
      errorMessage = result.message
      return
    }
    errorMessage = ""
    pending = result.certificates
    paste = ""
  }

  async function save() {
    saving = true
    errorMessage = ""
    try {
      const response = await consoleFetch("/api/v1/settings/trusted-certificates", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ certificates: pending }),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(statusMessage(response.status, body, SAVE_FAILED))
      adopt(body.data)
      addToast("Trusted certificate authorities saved. Devices apply them at their next configuration sync.")
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : SAVE_FAILED
    } finally {
      saving = false
    }
  }
</script>

{#if loading}
  <PanelSkeleton />
{:else if settings}
  <div class="card p-6 space-y-6">
    <div>
      <div class="text-xs font-semibold uppercase tracking-widest text-[var(--ellmgate-text-secondary)]">
        Trusted Certificate Authorities
      </div>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">
        Extra authorities devices trust beside the public roots, such as a TLS-inspecting proxy's. Each must be a current
        authority (CA:true); devices never turn certificate checks off.
      </p>
    </div>

    {#if errorMessage}
      <SettingsNotice tone="error" role="alert">{errorMessage}</SettingsNotice>
    {/if}

    {#if pending.length === 0}
      <p class="text-sm text-[var(--ellmgate-text-secondary)]">No extra certificate authorities. Devices trust the public roots only.</p>
    {:else}
      <ul class="space-y-3">
        {#each pending as pem, index (pem)}
          {@const entry = saved.get(pem)}
          <li class="flex items-start justify-between gap-4 rounded-lg border border-[var(--ellmgate-border)] p-3">
            <div class="min-w-0 space-y-1">
              <div class="text-sm font-medium text-[var(--ellmgate-text)] break-words">
                {entry?.summary?.subject ?? "Not saved yet"}
              </div>
              {#if entry?.summary}
                <div class="font-mono text-xs text-[var(--ellmgate-text-secondary)] break-all">{entry.summary.fingerprintSha256}</div>
                <div class="text-xs text-[var(--ellmgate-text-secondary)]">
                  Valid until {new Date(entry.summary.notAfter).toLocaleDateString()}
                </div>
              {/if}
            </div>
            <div class="flex shrink-0 items-center gap-2">
              {#if entry}
                <span class="badge {entry.usable ? 'badge-green' : 'badge-red'}">{entry.usable ? "Trusted" : "Not usable"}</span>
              {:else}
                <span class="badge badge-gray">Pending</span>
              {/if}
              <button type="button" class="btn-ghost-destructive" onclick={() => (pending = removeCertificate(pending, index))}>
                Remove
              </button>
            </div>
          </li>
        {/each}
      </ul>
    {/if}

    <label class="block text-sm">
      <span class="font-medium text-[var(--ellmgate-text)]">Add a certificate authority</span>
      <textarea
        class="input-field mt-1.5 font-mono"
        rows="5"
        spellcheck="false"
        placeholder="-----BEGIN CERTIFICATE-----"
        value={paste}
        oninput={(event) => (paste = event.currentTarget.value)}
      ></textarea>
    </label>
    <div class="flex justify-end gap-2">
      <button type="button" class="btn-secondary" onclick={add}>Add to list</button>
      <button type="button" class="btn-primary" disabled={saving || !changed} onclick={save}>
        {saving ? "Saving..." : "Save authorities"}
      </button>
    </div>
  </div>
{:else}
  <SettingsNotice tone="error" role="alert">{errorMessage || LOAD_FAILED}</SettingsNotice>
{/if}
