<script lang="ts">
  import SettingsNotice from "#lib/components/settings/SettingsNotice.svelte"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { readData } from "#lib/console-read.ts"
  import {
    TenantKeyStatus,
    canCancelTenantKeyRotation,
    canRotateTenantKey,
    canStartTenantKeyRotation,
    sealedFamilyLabel,
    tenantKeyAgeLabel,
    tenantKeyRotationCancelPath,
    tenantKeyRotationNotice,
    tenantKeyRotationProgress,
    tenantKeyRotationRunning,
    tenantKeyRotationSummary,
  } from "#lib/tenant-key-status.ts"
  import PanelSkeleton from "#lib/components/PanelSkeleton.svelte"
  import RecoveryKeyPanel from "#lib/components/RecoveryKeyPanel.svelte"
  import { onDestroy, onMount } from "svelte"
  import { page } from "$app/state"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { CircleSlash, KeyRound, RotateCw, ShieldCheck, TriangleAlert } from "@lucide/svelte"
  import { ENCRYPTION_KEYS_COPY as COPY, cancelRotationWarning, keyProviderLabel } from "./encryption-keys-copy.ts"

  let status = $state<TenantKeyStatus | null>(null)
  let loading = $state(true)
  let forbidden = $state(false)
  let rotating = $state(false)
  let confirmRotate = $state(false)
  let cancelling = $state(false)
  let confirmCancel = $state(false)

  const canRotate = $derived(canRotateTenantKey(page.data.permissionFlags))
  const canStart = $derived(status ? canStartTenantKeyRotation(page.data.permissionFlags, status) : false)
  const running = $derived(status ? tenantKeyRotationRunning(status) : false)
  const canCancel = $derived(status ? canCancelTenantKeyRotation(page.data.permissionFlags, status) : false)

  const POLL_INTERVAL_MS = 3000
  let pollTimer: ReturnType<typeof setTimeout> | null = null

  onMount(() => {
    void loadStatus()
  })

  onDestroy(stopPolling)

  function stopPolling() {
    if (pollTimer) clearTimeout(pollTimer)
    pollTimer = null
  }

  function schedulePoll() {
    stopPolling()
    if (status && tenantKeyRotationRunning(status)) {
      pollTimer = setTimeout(() => void loadStatus(false), POLL_INTERVAL_MS)
    }
  }

  async function loadStatus(showSkeleton = true) {
    if (showSkeleton) loading = true
    forbidden = false
    try {
      const res = await consoleFetch("/api/v1/security/tenant-key")
      if (res.status === 403) {
        forbidden = true
        return
      }
      if (!res.ok) throw new Error("request failed")
      const parsed = await readData(res, TenantKeyStatus)
      if (!parsed) throw new Error("unexpected reply")
      status = parsed
      schedulePoll()
    } catch {
      addToast("Failed to load encryption key status.", "error")
    } finally {
      loading = false
    }
  }

  async function rotate() {
    if (!canStart) return
    rotating = true
    try {
      const res = await consoleFetch("/api/v1/security/tenant-key/rotations", { method: "POST" })
      if (!res.ok) {
        const err = await res.json().catch(() => null)
        addToast(errorMessageOf(err, "Key rotation failed."), "error")
        return
      }
      addToast("Data key rotation started. Stored secrets are moving to the new key in the background.")
      confirmRotate = false
      await loadStatus()
    } catch {
      addToast("Key rotation failed.", "error")
    } finally {
      rotating = false
    }
  }

  async function cancelRotation() {
    const rotation = status?.rotation
    if (!canCancel || !rotation) return
    cancelling = true
    try {
      const res = await consoleFetch(tenantKeyRotationCancelPath(rotation), { method: "POST" })
      if (!res.ok) {
        const err = await res.json().catch(() => null)
        addToast(errorMessageOf(err, "The rotation could not be cancelled."), "error")
        return
      }
      addToast(`Rotation cancelled. Key version ${rotation.fromVersion} stays active.`)
      confirmCancel = false
      await loadStatus()
    } catch {
      addToast("The rotation could not be cancelled.", "error")
    } finally {
      cancelling = false
    }
  }

  function formatDate(value: string | null): string {
    if (!value) return "Never"
    const d = new Date(value)
    if (Number.isNaN(d.getTime())) return "Never"
    return d.toLocaleString()
  }
</script>

<div class="space-y-4">
  {#if loading}
    <PanelSkeleton />
  {:else if forbidden}
    <div class="card p-6 flex items-start gap-3">
      <TriangleAlert class="h-5 w-5 shrink-0 text-[var(--ellmgate-warning)]" />
      <div>
        <h3 class="text-base font-medium text-[var(--ellmgate-text)]">{COPY.forbiddenTitle}</h3>
        <p class="mt-0.5 text-sm text-[var(--ellmgate-text-secondary)]">{COPY.forbiddenBody}</p>
      </div>
    </div>
  {:else if status}
    <div class="card divide-y divide-[var(--border)]">
      <div class="key-row">
        <KeyRound class="key-row-icon" aria-hidden="true" />
        <div class="min-w-0 flex-1">
          <h3 class="text-sm font-medium text-[var(--ellmgate-text)]">{COPY.providerTitle}</h3>
          <p class="key-row-help">{COPY.providerHelp}</p>
          <p class="key-row-help">{COPY.providerChange}</p>
        </div>
        <span class="badge badge-blue shrink-0">{keyProviderLabel(status.keyProvider)}</span>
      </div>

      <div class="key-row">
        <ShieldCheck class="key-row-icon" aria-hidden="true" />
        <div class="min-w-0 flex-1 space-y-3">
          <div>
            <h3 class="text-sm font-medium text-[var(--ellmgate-text)]">{COPY.dataKeyTitle}</h3>
            <p class="key-row-help">{COPY.dataKeyHelp}</p>
          </div>
          {#if !status.initialised}
            <p class="text-sm text-[var(--ellmgate-text-secondary)]">{COPY.noDataKey}</p>
          {:else}
            <dl class="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <div>
                <dt class="key-fact-label">Created</dt>
                <dd class="key-fact-value">{formatDate(status.createdAt)}</dd>
              </div>
              <div>
                <dt class="key-fact-label">Last rotated</dt>
                <dd class="key-fact-value">{formatDate(status.rotatedAt)}</dd>
              </div>
              <div>
                <dt class="key-fact-label">Key age</dt>
                <dd class="key-fact-value">{tenantKeyAgeLabel(status.ageDays)}</dd>
              </div>
              {#if status.activeVersion !== null}
                <div>
                  <dt class="key-fact-label">Active version</dt>
                  <dd class="key-fact-value font-mono tabular-nums">{status.activeVersion}</dd>
                </div>
              {/if}
            </dl>
            {@const notice = tenantKeyRotationNotice(status)}
            {#if notice?.kind === "overdue"}
              <SettingsNotice tone="error" role="status">{notice.text}</SettingsNotice>
            {:else if notice}
              <p class="text-xs text-[var(--ellmgate-text-secondary)]">{notice.text}</p>
            {/if}
          {/if}
        </div>
      </div>
    </div>

    <div class="card">
      <div class="space-y-4 p-5">
        <div>
          <h3 class="text-sm font-medium text-[var(--ellmgate-text)]">{COPY.rotateTitle}</h3>
          <p class="key-row-help">{COPY.rotateHelp}</p>
        </div>

        <SettingsNotice tone="warning">{COPY.rotateWarning}</SettingsNotice>

        {#if status.rotation}
          {@const rotation = status.rotation}
          {@const progress = tenantKeyRotationProgress(rotation)}
          <div class="rotation-progress space-y-3" aria-live="polite">
            <div class="flex items-start gap-2">
              {#if rotation.phase === "blocked"}
                <TriangleAlert class="mt-0.5 h-4 w-4 shrink-0 text-[var(--destructive)]" aria-hidden="true" />
              {:else if rotation.phase === "completed"}
                <ShieldCheck class="mt-0.5 h-4 w-4 shrink-0 text-[var(--primary)]" aria-hidden="true" />
              {:else if rotation.phase === "cancelled"}
                <CircleSlash class="mt-0.5 h-4 w-4 shrink-0 text-[var(--ellmgate-text-secondary)]" aria-hidden="true" />
              {:else}
                <RotateCw class="mt-0.5 h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none text-[var(--primary)]" aria-hidden="true" />
              {/if}
              <p class="text-sm text-[var(--ellmgate-text)]">{tenantKeyRotationSummary(rotation)}</p>
            </div>
            {#if rotation.status === "running"}
              <div
                class="h-2 w-full overflow-hidden rounded-full bg-[var(--muted)]"
                role="progressbar"
                aria-label="Secrets moved to the new key"
                aria-valuemin="0"
                aria-valuemax="100"
                aria-valuenow={progress.percent}
              >
                <div class="h-full rounded-full bg-[var(--primary)] transition-all motion-reduce:transition-none" style="width: {progress.percent}%"></div>
              </div>
            {/if}
            {#if rotation.families.length > 0}
              <ul class="grid grid-cols-1 gap-x-4 gap-y-1 text-xs text-[var(--ellmgate-text-secondary)] sm:grid-cols-2">
                {#each rotation.families as family (family.family)}
                  <li class="flex justify-between gap-2">
                    <span>{sealedFamilyLabel(family.family)}</span>
                    <span class={family.unreadable > 0 ? "text-[var(--destructive)]" : ""}>
                      {family.resealed} moved{#if family.remaining > 0}, {family.remaining} to go{/if}{#if family.unreadable > 0}, {family.unreadable} unreadable{/if}
                    </span>
                  </li>
                {/each}
              </ul>
            {/if}
            <p class="text-xs text-[var(--ellmgate-text-secondary)]">
              Started {formatDate(rotation.startedAt)}{#if rotation.completedAt}, completed {formatDate(rotation.completedAt)}{/if}{#if rotation.cancelledAt}, cancelled {formatDate(rotation.cancelledAt)}{/if}.
              {COPY.auditNote}
            </p>
            {#if canCancel}
              {#if confirmCancel}
                <div class="space-y-2">
                  <p class="text-xs text-[var(--ellmgate-text-secondary)]">{cancelRotationWarning(rotation.fromVersion, rotation.toVersion)}</p>
                  <div class="flex flex-wrap items-center gap-3">
                    <button class="btn-secondary" onclick={cancelRotation} disabled={cancelling}>
                      {cancelling ? "Cancelling..." : "Confirm cancel"}
                    </button>
                    <button class="btn-secondary" onclick={() => { confirmCancel = false }} disabled={cancelling}>Keep waiting</button>
                  </div>
                </div>
              {:else}
                <button class="btn-secondary" onclick={() => { confirmCancel = true }}>Cancel rotation</button>
              {/if}
            {/if}
          </div>
        {/if}
      </div>

      <div class="rotate-bar">
        {#if !canRotate}
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">{COPY.readOnly}</p>
        {:else if running}
          <p class="text-sm text-[var(--ellmgate-text-secondary)]">{COPY.rotationRunning}</p>
        {:else if confirmRotate}
          <p class="text-sm text-[var(--ellmgate-text)]">{COPY.rotateConfirm}</p>
          <div class="flex flex-wrap items-center gap-3">
            <button class="btn-secondary" onclick={() => { confirmRotate = false }} disabled={rotating}>Cancel</button>
            <button class="btn-primary inline-flex items-center gap-2" onclick={rotate} disabled={rotating || !canStart}>
              <RotateCw class="h-4 w-4 {rotating ? 'animate-spin motion-reduce:animate-none' : ''}" aria-hidden="true" />
              {rotating ? "Starting..." : "Confirm rotation"}
            </button>
          </div>
        {:else}
          <p class="text-sm text-[var(--ellmgate-text-secondary)]">{status.initialised ? COPY.rotateAudited : COPY.nothingToRotate}</p>
          <button
            class="btn-primary inline-flex items-center gap-2"
            onclick={() => { confirmRotate = true }}
            disabled={!canStart}
          >
            <RotateCw class="h-4 w-4" aria-hidden="true" />
            Rotate data key
          </button>
        {/if}
      </div>
    </div>
  {/if}

  <RecoveryKeyPanel />
</div>

<style>
  .key-row {
    display: flex;
    align-items: flex-start;
    gap: 0.875rem;
    padding: 1.125rem 1.25rem;
  }

  .key-row :global(.key-row-icon) {
    width: 1.125rem;
    height: 1.125rem;
    flex-shrink: 0;
    margin-top: 0.125rem;
    color: var(--ellmgate-primary);
  }

  .key-row-help {
    margin-top: 0.25rem;
    max-width: 44rem;
    font-size: 0.8125rem;
    line-height: 1.25rem;
    color: var(--ellmgate-text-secondary);
  }

  .key-fact-label {
    font-size: 0.6875rem;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--ellmgate-text-secondary);
  }

  .key-fact-value {
    margin-top: 0.125rem;
    font-size: 0.875rem;
    color: var(--ellmgate-text);
  }

  .rotation-progress {
    border-radius: 0.5rem;
    border: 1px solid var(--border);
    background: color-mix(in srgb, var(--ellmgate-text) 2.5%, var(--card));
    padding: 1rem;
  }

  .rotate-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem 1rem;
    padding: 0.875rem 1.25rem;
    border-top: 1px solid var(--border);
    background: color-mix(in srgb, var(--ellmgate-text) 2.5%, var(--card));
    border-bottom-left-radius: inherit;
    border-bottom-right-radius: inherit;
  }
</style>
