<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { onDestroy } from "svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { ResetPasswordPanelModel } from "./reset-password-panel"

  type Issued = ResetPasswordPanelModel.RevocationFlags & { temporaryPassword: string; expiresAt: string }

  let { userId, displayName, hasDraft = $bindable(false) }: { userId: string; displayName: string; hasDraft?: boolean } = $props()

  let open = $state(false)
  let adminPassword = $state("")
  let submitting = $state(false)
  let error: string | null = $state(null)
  let issued: Issued | null = $state(null)
  let copied = $state(false)
  let hiddenAfterTimeout = $state(false)
  let hideTimer: ReturnType<typeof setTimeout> | null = null

  $effect(() => { hasDraft = adminPassword.length > 0 || issued !== null })

  function cancelHideTimer(): void {
    if (hideTimer !== null) clearTimeout(hideTimer)
    hideTimer = null
  }

  function hideIssued(): void {
    cancelHideTimer()
    issued = null
    copied = false
  }

  function reset(): void {
    hideIssued()
    open = false
    adminPassword = ""
    error = null
    hiddenAfterTimeout = false
  }

  function showIssued(value: Issued): void {
    issued = value
    hiddenAfterTimeout = false
    cancelHideTimer()
    hideTimer = setTimeout(() => {
      hideIssued()
      open = false
      hiddenAfterTimeout = true
    }, ResetPasswordPanelModel.SHOWN_FOR_MS)
  }

  onDestroy(hideIssued)

  function formatExpiry(iso: string): string {
    return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
  }

  async function submit(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    submitting = true
    error = null
    try {
      const response = await consoleFetch(`/api/v1/users/${userId}/password-reset`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ adminPassword }),
      })
      const body = (await response.json().catch(() => ({}))) as { data?: Issued; error?: string }
      adminPassword = ""
      if (!response.ok || !body.data) {
        error = errorMessageOf(body, "The password could not be reset. Try again.")
        return
      }
      showIssued(body.data)
      addToast(
        ResetPasswordPanelModel.toastMessage(displayName, body.data),
        ResetPasswordPanelModel.revocationIncomplete(body.data) ? "warning" : "success",
      )
    } catch {
      adminPassword = ""
      error = "The password could not be reset. Check your connection and try again."
    } finally {
      submitting = false
    }
  }

  async function copy(): Promise<void> {
    if (!issued) return
    const value = issued.temporaryPassword
    try {
      await navigator.clipboard.writeText(value)
      copied = true
      setTimeout(() => {
        void ResetPasswordPanelModel.clearClipboardIfUnchanged(navigator.clipboard, value)
      }, ResetPasswordPanelModel.CLIPBOARD_CLEAR_MS)
    } catch {
      copied = false
    }
  }
</script>

<div class="space-y-3 rounded-xl border border-[var(--ellmgate-border)] p-4">
  <div class="flex items-center justify-between gap-3">
    <div>
      <p class="text-sm font-medium text-[var(--ellmgate-text)]">Reset password</p>
      <p class="text-xs text-[var(--ellmgate-text-secondary)]">
        Issues a temporary password that expires in 72 hours, signs the user out of every console session and app, and
        makes them choose a new password at their next sign-in.
      </p>
    </div>
    {#if !open && !issued}
      <button type="button" class="btn-ghost shrink-0" onclick={() => (open = true)}>Reset password</button>
    {/if}
  </div>

  {#if issued}
    <div class="space-y-3">
      <div class="alert-warning rounded-lg px-3 py-2 text-sm" role="status">
        This temporary password is shown once and is hidden again after two minutes. Give it to {displayName} over a
        trusted channel. It expires {formatExpiry(issued.expiresAt)}.
      </div>
      <div class="flex items-center justify-between">
        <span class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Temporary password</span>
        <button type="button" class="btn-ghost text-xs" onclick={copy}>{copied ? "Copied" : "Copy"}</button>
      </div>
      <code
        class="block select-all break-all rounded-lg border border-[var(--ellmgate-border)] bg-[var(--ellmgate-background)] p-3 font-mono text-sm text-[var(--ellmgate-text)]"
        >{issued.temporaryPassword}</code
      >
      <div class="flex justify-end">
        <button type="button" class="btn-primary" onclick={reset}>Done</button>
      </div>
    </div>
  {:else if hiddenAfterTimeout && !open}
    <p class="text-xs text-[var(--ellmgate-text-secondary)]" role="status">
      The temporary password is no longer shown. If it did not reach {displayName}, reset the password again.
    </p>
  {:else if open}
    <form class="space-y-3" onsubmit={submit}>
      <p class="text-sm text-[var(--ellmgate-text)]">
        The console generates a strong temporary password for {displayName}. You see it once, for two minutes.
      </p>

      <label class="block space-y-1">
        <span class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Your password, to confirm it is you</span>
        <input
          id="reset-admin-{userId}"
          type="password"
          class="input-field"
          autocomplete="current-password"
          required
          bind:value={adminPassword}
        />
      </label>

      {#if error}
        <p class="text-sm text-[var(--ellmgate-error)]" role="alert">{error}</p>
      {/if}

      <div class="flex justify-end gap-2">
        <button type="button" class="btn-secondary" onclick={reset} disabled={submitting}>Cancel</button>
        <button type="submit" class="btn-primary" disabled={submitting || !adminPassword}>
          {submitting ? "Resetting..." : "Reset password"}
        </button>
      </div>
    </form>
  {/if}
</div>
