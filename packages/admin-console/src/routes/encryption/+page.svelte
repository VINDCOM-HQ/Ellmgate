<script lang="ts">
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

  const PROVIDER_LABELS: Record<string, string> = {
    builtin: "Built-in (local ENCRYPTION_KEY)",
    "aws-kms": "AWS KMS",
    "azure-kv": "Azure Key Vault",
    vault: "HashiCorp Vault",
    onepassword: "1Password",
    bitwarden: "Bitwarden Secrets Manager",
  }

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

  function providerLabel(key: string | null): string {
    if (!key) return "Unknown"
    return PROVIDER_LABELS[key] ?? key
  }

  function formatDate(value: string | null): string {
    if (!value) return "Never"
    const d = new Date(value)
    if (Number.isNaN(d.getTime())) return "Never"
    return d.toLocaleString()
  }
</script>

<svelte:head>
  <title>Encryption & Keys - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <div>
    <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">Encryption & Keys</h1>
    <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">
      Secrets are encrypted at rest with a per-tenant data key (DEK), wrapped by a key-encryption key (KEK) held by the
      configured key provider. Rotate the data key on a schedule or on suspected compromise.
    </p>
  </div>

  {#if loading}
    <PanelSkeleton />
  {:else if forbidden}
    <div class="card p-6 flex items-start gap-3">
      <TriangleAlert class="h-5 w-5 shrink-0 text-amber-500" />
      <div>
        <h2 class="text-base font-medium text-[var(--ellmgate-text)]">Administrator access required</h2>
        <p class="mt-0.5 text-sm text-[var(--ellmgate-text-secondary)]">
          Only administrators can view or rotate encryption keys.
        </p>
      </div>
    </div>
  {:else if status}
    <div class="card p-6 space-y-4">
      <div class="flex items-center gap-3">
        <KeyRound class="h-5 w-5 text-blue-500" />
        <div>
          <h2 class="text-base font-medium text-[var(--ellmgate-text)]">Key provider</h2>
          <p class="mt-0.5 text-sm text-[var(--ellmgate-text-secondary)]">
            Where the key-encryption key is held. Change it with the <code class="font-mono">KEY_PROVIDER</code> environment
            variable on the admin console.
          </p>
        </div>
      </div>
      <div class="rounded-lg bg-[color-mix(in_srgb,var(--ellmgate-surface)_80%,var(--ellmgate-background))] p-4">
        <span class="inline-flex items-center rounded-md bg-blue-50 dark:bg-blue-950/30 px-2 py-1 text-sm font-medium text-blue-700 dark:text-blue-400">
          {providerLabel(status.keyProvider)}
        </span>
      </div>
    </div>

    <div class="card p-6 space-y-4">
      <div class="flex items-center gap-3">
        <ShieldCheck class="h-5 w-5 text-emerald-500" />
        <div>
          <h2 class="text-base font-medium text-[var(--ellmgate-text)]">Tenant data key</h2>
          <p class="mt-0.5 text-sm text-[var(--ellmgate-text-secondary)]">
            The per-tenant DEK that encrypts this tenant's secrets. It is stored only in wrapped form.
          </p>
        </div>
      </div>

      {#if !status.initialised}
        <div class="rounded-lg bg-[color-mix(in_srgb,var(--ellmgate-surface)_80%,var(--ellmgate-background))] p-4 text-sm text-[var(--ellmgate-text-secondary)]">
          No data key has been created yet. One is generated automatically the first time a secret is stored for this
          tenant.
        </div>
      {:else}
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div class="rounded-lg bg-[color-mix(in_srgb,var(--ellmgate-surface)_80%,var(--ellmgate-background))] p-4">
            <div class="text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Created</div>
            <div class="mt-1 text-sm text-[var(--ellmgate-text)]">{formatDate(status.createdAt)}</div>
          </div>
          <div class="rounded-lg bg-[color-mix(in_srgb,var(--ellmgate-surface)_80%,var(--ellmgate-background))] p-4">
            <div class="text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Last rotated</div>
            <div class="mt-1 text-sm text-[var(--ellmgate-text)]">{formatDate(status.rotatedAt)}</div>
          </div>
          <div class="rounded-lg bg-[color-mix(in_srgb,var(--ellmgate-surface)_80%,var(--ellmgate-background))] p-4">
            <div class="text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Key age</div>
            <div class="mt-1 text-sm text-[var(--ellmgate-text)]">{tenantKeyAgeLabel(status.ageDays)}</div>
          </div>
        </div>

        {@const notice = tenantKeyRotationNotice(status)}
        {#if notice?.kind === "overdue"}
          <div class="rounded-lg bg-red-50 dark:bg-red-950/20 p-3 flex items-start gap-2">
            <TriangleAlert class="h-4 w-4 shrink-0 text-red-500 mt-0.5" />
            <p class="text-xs text-red-700 dark:text-red-400">{notice.text}</p>
          </div>
        {:else if notice}
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">{notice.text}</p>
        {/if}
      {/if}
    </div>

    <div class="card p-6 space-y-4">
      <div>
        <h2 class="text-base font-medium text-[var(--ellmgate-text)]">Rotate data key</h2>
        <p class="mt-0.5 text-sm text-[var(--ellmgate-text-secondary)]">
          Creates a new data key version and uses it for every new secret straight away. A background job then moves each
          stored secret to the new version in small batches. Every secret stays readable throughout, and the old key is
          retired only once nothing uses it. Clients need no changes.
        </p>
      </div>

      {#if status.activeVersion !== null}
        <p class="text-xs text-[var(--ellmgate-text-secondary)]">Active key version: {status.activeVersion}</p>
      {/if}

      {#if status.rotation}
        {@const rotation = status.rotation}
        {@const progress = tenantKeyRotationProgress(rotation)}
        <div
          class="rounded-lg bg-[color-mix(in_srgb,var(--ellmgate-surface)_80%,var(--ellmgate-background))] p-4 space-y-3"
          aria-live="polite"
        >
          <div class="flex items-start gap-2">
            {#if rotation.phase === "blocked"}
              <TriangleAlert class="h-4 w-4 shrink-0 text-[var(--destructive)] mt-0.5" />
            {:else if rotation.phase === "completed"}
              <ShieldCheck class="h-4 w-4 shrink-0 text-[var(--primary)] mt-0.5" />
            {:else if rotation.phase === "cancelled"}
              <CircleSlash class="h-4 w-4 shrink-0 text-[var(--ellmgate-text-secondary)] mt-0.5" />
            {:else}
              <RotateCw class="h-4 w-4 shrink-0 text-[var(--primary)] mt-0.5 animate-spin" />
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
              <div class="h-full rounded-full bg-[var(--primary)] transition-all" style="width: {progress.percent}%"></div>
            </div>
          {/if}
          {#if rotation.families.length > 0}
            <ul class="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 text-xs text-[var(--ellmgate-text-secondary)]">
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
            Start, progress, completion and cancellation are recorded in the Audit Trail.
          </p>
          {#if canCancel}
            {#if confirmCancel}
              <div class="space-y-2">
                <p class="text-xs text-[var(--ellmgate-text-secondary)]">
                  Cancelling keeps key version {rotation.fromVersion} active. Values already moved to key version
                  {rotation.toVersion} stay readable, and the next rotation moves them on.
                </p>
                <div class="flex items-center gap-3">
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

      <div class="rounded-lg bg-amber-50 dark:bg-amber-950/20 p-3">
        <p class="text-xs text-amber-700 dark:text-amber-400">
          Rotation is audited. Run it on your defined crypto period, or immediately if you suspect the key is compromised.
        </p>
      </div>

      {#if !canRotate}
        <p class="text-xs text-[var(--ellmgate-text-secondary)]">Read only. Rotating the data key needs the Manage the platform permission.</p>
      {:else if running}
        <p class="text-xs text-[var(--ellmgate-text-secondary)]">A rotation is in progress. You can start another once it finishes.</p>
      {:else if confirmRotate}
        <div class="flex items-center gap-3">
          <button class="btn-primary inline-flex items-center gap-2" onclick={rotate} disabled={rotating || !canStart}>
            <RotateCw class="h-4 w-4 {rotating ? 'animate-spin' : ''}" />
            {rotating ? "Starting..." : "Confirm rotation"}
          </button>
          <button class="btn-secondary" onclick={() => { confirmRotate = false }} disabled={rotating}>Cancel</button>
        </div>
      {:else}
        <button
          class="btn-primary inline-flex items-center gap-2"
          onclick={() => { confirmRotate = true }}
          disabled={!canStart}
        >
          <RotateCw class="h-4 w-4" />
          Rotate data key
        </button>
        {#if !status.initialised}
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">No data key to rotate yet.</p>
        {/if}
      {/if}
    </div>
  {/if}

  <RecoveryKeyPanel />
</div>
