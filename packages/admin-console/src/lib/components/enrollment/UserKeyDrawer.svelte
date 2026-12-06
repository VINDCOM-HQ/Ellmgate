<script lang="ts">
  import { KeyRound } from "@lucide/svelte"
  import { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
  import type { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"
  import ConfirmDialog from "#lib/components/ConfirmDialog.svelte"
  import EmptyState from "#lib/components/EmptyState.svelte"
  import LoadingSkeleton from "#lib/components/LoadingSkeleton.svelte"
  import Sheet from "#lib/components/Sheet.svelte"
  import { EnrollmentApi, type UserKeyListView } from "#lib/enrollment/enrollment-api.ts"
  import {
    attestationLabel,
    canRevokeUserKey,
    formatTimestamp,
    shortThumbprint,
    userKeyAttestation,
    userKeyStatusBadge,
    userKeyTierChip,
    userKeyUsage,
  } from "#lib/enrollment/enrollment-view.ts"

  let {
    activation,
    onclose,
    onchanged,
  }: {
    activation: EnrollmentToken.Activation | null
    onclose: () => void
    onchanged: () => void
  } = $props()

  let open = $state(false)
  let shownId = $state<string | null>(null)
  let list = $state<UserKeyListView | null>(null)
  let loading = $state(false)
  let errorMessage = $state("")
  let capError = $state("")
  let pendingRevoke = $state<EnrollmentUserKeyAdmin.UserKeyView | null>(null)
  let confirmOpen = $state(false)
  let blockOnRevoke = $state(true)
  let busy = $state(false)
  let capInput = $state("")

  let title = $derived(activation ? `Users on ${activation.reportedHostname ?? "this device"}` : "Users")
  let usage = $derived(activation ? userKeyUsage(activation) : null)
  let confirmMessage = $derived(
    pendingRevoke
      ? `${userName(pendingRevoke)} loses access on this device only. The rest of the device and their other devices are not affected.`
      : "",
  )

  $effect(() => {
    const id = activation?.id ?? null
    if (id && id !== shownId) {
      shownId = id
      open = true
      capInput = activation?.userKeyCapOverride == null ? "" : String(activation.userKeyCapOverride)
      capError = ""
      void load(id)
    }
  })

  function userName(entry: { userDisplayName: string | null; userEmail: string | null }): string {
    return entry.userDisplayName ?? entry.userEmail ?? "Deleted user"
  }

  async function load(activationId: string): Promise<void> {
    loading = true
    errorMessage = ""
    try {
      list = await EnrollmentApi.listUserKeys(activationId)
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : "Could not load the users of this device"
    } finally {
      loading = false
    }
  }

  async function run(action: () => Promise<unknown>): Promise<void> {
    const id = shownId
    if (!id) return
    busy = true
    errorMessage = ""
    try {
      await action()
      await load(id)
      onchanged()
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : "The change was not saved"
    } finally {
      busy = false
    }
  }

  function askRevoke(key: EnrollmentUserKeyAdmin.UserKeyView): void {
    pendingRevoke = key
    blockOnRevoke = true
    confirmOpen = true
  }

  function confirmRevoke(): void {
    const key = pendingRevoke
    pendingRevoke = null
    if (key) void run(() => EnrollmentApi.revokeUserKey(key.id, blockOnRevoke))
  }

  function saveCap(): void {
    const trimmed = capInput.trim()
    const cap = trimmed === "" ? null : Number(trimmed)
    if (cap !== null && (!Number.isInteger(cap) || cap < 1 || cap > EnrollmentToken.MAX_USER_KEY_CAP)) {
      capError = `Enter a whole number from 1 to ${EnrollmentToken.MAX_USER_KEY_CAP}, or leave it empty for the default.`
      return
    }
    capError = ""
    const id = shownId
    if (id) void run(() => EnrollmentApi.setUserKeyCap(id, cap))
  }

  function dismiss(): void {
    shownId = null
    list = null
    pendingRevoke = null
    onclose()
  }
</script>

<Sheet
  bind:open
  {title}
  description="Each user on a machine-enrolled device registers their own key."
  width="3xl"
  onDismiss={dismiss}
>
  {#snippet content()}
    <div class="space-y-6 px-6 py-5">
      {#if activation && usage}
        <dl class="grid grid-cols-2 gap-4 text-sm">
          <div>
            <dt class="text-xs text-[var(--ellmgate-text-secondary)]">Attestation key</dt>
            <dd class="text-[var(--ellmgate-text)]">{attestationLabel(activation)}</dd>
          </div>
          <div>
            <dt class="text-xs text-[var(--ellmgate-text-secondary)]">Active user keys</dt>
            <dd class="text-[var(--ellmgate-text)]">{usage.label}</dd>
          </div>
        </dl>
        <form
          class="flex items-end gap-2"
          onsubmit={(event) => {
            event.preventDefault()
            saveCap()
          }}
        >
          <div>
            <label for="user-key-cap" class="text-xs text-[var(--ellmgate-text-secondary)]">User limit</label>
            <input
              id="user-key-cap"
              class="input-field w-24 text-sm"
              inputmode="numeric"
              placeholder="Default"
              aria-invalid={capError ? "true" : undefined}
              aria-describedby={capError ? "user-key-cap-error" : undefined}
              bind:value={capInput}
            />
          </div>
          <button type="submit" class="btn-secondary text-sm" disabled={busy}>Save</button>
        </form>
        {#if capError}
          <p id="user-key-cap-error" class="text-xs text-[var(--destructive)]" role="alert">{capError}</p>
        {/if}
      {/if}

      {#if errorMessage}
        <div class="alert-error rounded-lg px-3 py-2 text-sm" role="alert">{errorMessage}</div>
      {/if}

      <table class="data-table">
        <thead>
          <tr>
            <th>User</th>
            <th>Tier</th>
            <th>Attested</th>
            <th>Last seen</th>
            <th>Status</th>
            <th>Key</th>
            <th><span class="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {#if loading && !list}
            <LoadingSkeleton colspan={7} columns={7} />
          {:else if !list || list.keys.length === 0}
            <EmptyState
              icon={KeyRound}
              colspan={7}
              title="No user keys"
              message="Users appear here after their engine registers a key on this device."
            />
          {:else}
            {#each list.keys as key (key.id)}
              {@const tier = userKeyTierChip(key)}
              {@const status = userKeyStatusBadge(key)}
              {@const attested = userKeyAttestation(key, list.attestationMaxAgeHours)}
              <tr>
                <td class="text-sm text-[var(--ellmgate-text)]">{userName(key)}</td>
                <td><span class={tier.className} title={tier.title}>{tier.label}</span></td>
                <td
                  class="text-sm {attested.stale
                    ? 'text-[var(--ellmgate-warning)]'
                    : 'text-[var(--ellmgate-text-secondary)]'}"
                >
                  {attested.label}
                </td>
                <td class="text-sm text-[var(--ellmgate-text-secondary)]">{formatTimestamp(key.lastSeenAt)}</td>
                <td><span class={status.className}>{status.label}</span></td>
                <td class="font-mono text-xs text-[var(--ellmgate-text-secondary)]" title={key.keyThumbprint}>
                  {shortThumbprint(key.keyThumbprint)}
                </td>
                <td class="text-right">
                  {#if canRevokeUserKey(key)}
                    <button
                      type="button"
                      class="btn-ghost-destructive text-xs"
                      disabled={busy}
                      aria-label={`Revoke ${userName(key)} on this device`}
                      onclick={() => askRevoke(key)}
                    >
                      Revoke for this user
                    </button>
                  {/if}
                </td>
              </tr>
            {/each}
          {/if}
        </tbody>
      </table>

      {#if list && list.blocks.length > 0}
        <section aria-labelledby="user-key-blocks-title">
          <h3 id="user-key-blocks-title" class="mb-2 text-sm font-semibold text-[var(--ellmgate-text)]">
            Blocked on this device
          </h3>
          <ul class="divide-y divide-[var(--ellmgate-border)] rounded-md border border-[var(--ellmgate-border)]">
            {#each list.blocks as block (block.userId)}
              <li class="flex items-center justify-between px-3 py-2 text-sm">
                <span class="text-[var(--ellmgate-text)]">
                  {userName(block)}
                  <span class="text-xs text-[var(--ellmgate-text-secondary)]">since {formatTimestamp(block.blockedAt)}</span>
                </span>
                <button
                  type="button"
                  class="btn-ghost text-xs"
                  disabled={busy}
                  aria-label={`Allow ${userName(block)} again on this device`}
                  onclick={() => {
                    const id = shownId
                    if (id) void run(() => EnrollmentApi.clearUserKeyBlock(id, block.userId))
                  }}
                >
                  Allow again
                </button>
              </li>
            {/each}
          </ul>
        </section>
      {/if}
    </div>
  {/snippet}
</Sheet>

<ConfirmDialog
  bind:open={confirmOpen}
  title="Revoke this user on this device"
  message={confirmMessage}
  confirmLabel="Revoke"
  onconfirm={confirmRevoke}
  oncancel={() => (pendingRevoke = null)}
>
  {#snippet details()}
    <label class="flex items-start gap-2 text-sm text-[var(--ellmgate-text)]">
      <input type="checkbox" bind:checked={blockOnRevoke} />
      <span>Block this user on this device until an administrator allows them again</span>
    </label>
  {/snippet}
</ConfirmDialog>
