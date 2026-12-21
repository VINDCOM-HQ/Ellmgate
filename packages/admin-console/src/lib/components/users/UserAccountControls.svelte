<script lang="ts">
  import { UserCheck, UserX } from "@lucide/svelte"
  import ResetPasswordPanel from "./ResetPasswordPanel.svelte"
  import { formatDate, isServiceAccount, type User } from "./user-directory.ts"
  import { UserActions } from "./user-actions.ts"

  let {
    user,
    passwordDraft = $bindable(false),
    lock,
    canResetPassword,
    toggling,
    suspending,
    onToggleEnabled,
    onSuspend,
    onRestore,
  }: {
    user: User
    passwordDraft?: boolean
    lock: UserActions.Lock | null
    canResetPassword: boolean
    toggling: boolean
    suspending: boolean
    onToggleEnabled: () => void
    onSuspend: () => void
    onRestore: () => void
  } = $props()

  const suspendable = $derived(!isServiceAccount(user) && user.isOwner !== true)
  const showSuspension = $derived(suspendable && (lock === null || Boolean(user.suspendedAt)))
</script>

<div class="space-y-3">
  <div class="alert {user.enabled ? 'alert-success' : 'alert-error'} items-center justify-between p-4">
    <div class="flex items-center gap-3">
      {#if user.enabled}
        <UserCheck class="h-5 w-5 shrink-0 text-[var(--ellmgate-success)]" aria-hidden="true" />
        <div>
          <p class="text-sm font-medium text-[var(--ellmgate-text)]">Active</p>
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">User can access the platform</p>
        </div>
      {:else}
        <UserX class="h-5 w-5 shrink-0 text-[var(--ellmgate-error)]" aria-hidden="true" />
        <div>
          <p class="text-sm font-medium text-[var(--ellmgate-text)]">Disabled</p>
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">User access is suspended</p>
        </div>
      {/if}
    </div>
    {#if lock === null}
      <button
        class={user.enabled ? "btn-ghost-destructive" : "btn-ghost text-[var(--ellmgate-success)]"}
        disabled={toggling}
        onclick={onToggleEnabled}
      >
        {toggling ? "..." : user.enabled ? "Disable User" : "Enable User"}
      </button>
    {/if}
  </div>

  {#if showSuspension}
    <div class="flex items-center justify-between p-4 rounded-xl border border-[var(--ellmgate-border)]">
      <div>
        {#if user.suspendedAt}
          <p class="text-sm font-medium text-[var(--ellmgate-text)]">Suspended</p>
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">
            Since {formatDate(user.suspendedAt)}. Model requests, agent configuration and console sign-in are refused.
          </p>
        {:else}
          <p class="text-sm font-medium text-[var(--ellmgate-text)]">Suspend user</p>
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">
            Stops model requests through the gateway, agent bootstrap and configuration, and signs the user out of the console.
          </p>
        {/if}
      </div>
      {#if lock === null}
        <button
          class={user.suspendedAt ? "btn-ghost text-[var(--ellmgate-success)]" : "btn-ghost-destructive"}
          disabled={suspending}
          onclick={() => (user.suspendedAt ? onRestore() : onSuspend())}
        >
          {suspending ? "..." : user.suspendedAt ? "Restore" : "Suspend"}
        </button>
      {/if}
    </div>
  {/if}

  {#if canResetPassword}
    {#key user.id}
      <ResetPasswordPanel bind:hasDraft={passwordDraft} userId={user.id} displayName={user.displayName} />
    {/key}
  {/if}

  {#if lock !== null && !isServiceAccount(user)}
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">{UserActions.lockMessage(lock)}</p>
  {/if}
</div>
