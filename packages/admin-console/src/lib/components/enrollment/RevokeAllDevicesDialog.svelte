<script lang="ts">
  let {
    open = $bindable(false),
    busy,
    errorMessage,
    onconfirm,
  }: {
    open?: boolean
    busy: boolean
    errorMessage: string
    onconfirm: (password: string | undefined) => void
  } = $props()

  let password = $state("")
  let acknowledged = $state(false)

  function close(): void {
    open = false
    password = ""
    acknowledged = false
  }

  function confirm(): void {
    const value = password.trim() ? password : undefined
    password = ""
    onconfirm(value)
  }

  function handleKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape") close()
  }
</script>

{#if open}
  <div
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
    role="dialog"
    aria-modal="true"
    aria-labelledby="revoke-all-title"
    tabindex="-1"
    onkeydown={handleKeydown}
  >
    <form
      class="card w-full max-w-md"
      onsubmit={(event) => {
        event.preventDefault()
        confirm()
      }}
    >
      <div class="border-b border-[var(--ellmgate-border)] px-6 py-4">
        <h3 id="revoke-all-title" class="text-lg font-semibold text-[var(--ellmgate-text)]">Revoke every device</h3>
      </div>
      <div class="space-y-4 px-6 py-5 text-sm text-[var(--ellmgate-text)]">
        <div class="alert-warning rounded-lg px-3 py-2">
          Every enrolled device stops receiving configuration within a minute and must be enrolled again with a new
          token. Devices keep their local trust so they can show why they were refused.
        </div>
        <p class="text-[var(--ellmgate-text-secondary)]">
          Only the owner can do this. Local owner accounts confirm with their password. Owners who sign in with single
          sign-on must have signed in within the last five minutes; sign out and back in first if needed.
        </p>
        <div>
          <label for="revoke-all-password" class="mb-1 block font-medium">Owner password (local accounts)</label>
          <input
            id="revoke-all-password"
            type="password"
            class="input-field w-full"
            autocomplete="current-password"
            maxlength="512"
            bind:value={password}
          />
        </div>
        <label class="flex items-start gap-2">
          <input type="checkbox" bind:checked={acknowledged} />
          <span>I understand every device must be re-enrolled.</span>
        </label>
        {#if errorMessage}
          <div class="alert-error rounded-lg px-3 py-2" role="alert">{errorMessage}</div>
        {/if}
      </div>
      <div class="flex justify-end gap-3 border-t border-[var(--ellmgate-border)] px-6 py-4">
        <button type="button" class="btn-secondary" onclick={close}>Cancel</button>
        <button type="submit" class="btn-destructive" disabled={busy || !acknowledged}>
          {busy ? "Revoking…" : "Revoke every device"}
        </button>
      </div>
    </form>
  </div>
{/if}
