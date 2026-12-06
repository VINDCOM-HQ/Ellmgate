<script lang="ts">
  let {
    open = $bindable(false),
    target = "off",
    busy,
    errorMessage,
    onconfirm,
  }: {
    open?: boolean
    target?: "off" | "report" | "widen"
    busy: boolean
    errorMessage: string
    onconfirm: (password: string | undefined) => void
  } = $props()

  const WORDING = {
    off: {
      title: "Stop requiring an enrolled device",
      warning: "Agents on devices that are not enrolled can use the console and the gateway again within a minute.",
      action: "Turn off",
      busy: "Turning off…",
    },
    report: {
      title: "Report instead of enforcing",
      warning:
        "Agents on devices that are not enrolled can use the console and the gateway again within a minute. Refusals are only reported.",
      action: "Switch to report only",
      busy: "Switching…",
    },
    widen: {
      title: "Widen the attestation window",
      warning:
        "Devices whose last machine attestation is older than the current window are admitted again within a minute, until the wider window passes.",
      action: "Widen window",
      busy: "Widening…",
    },
  } as const

  const wording = $derived(WORDING[target])
  let password = $state("")

  function close(): void {
    open = false
    password = ""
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
    aria-labelledby="disable-enrolled-device-title"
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
        <h3 id="disable-enrolled-device-title" class="text-lg font-semibold text-[var(--ellmgate-text)]">
          {wording.title}
        </h3>
      </div>
      <div class="space-y-4 px-6 py-5 text-sm text-[var(--ellmgate-text)]">
        <div class="alert-warning rounded-lg px-3 py-2">{wording.warning}</div>
        <p class="text-[var(--ellmgate-text-secondary)]">
          Only the owner can do this. Local owner accounts confirm with their password. Owners who sign in with single
          sign-on must have signed in within the last five minutes.
        </p>
        <div>
          <label for="disable-enrolled-device-password" class="mb-1 block font-medium">Owner password (local accounts)</label>
          <input
            id="disable-enrolled-device-password"
            type="password"
            class="input-field w-full"
            autocomplete="current-password"
            maxlength="512"
            bind:value={password}
          />
        </div>
        {#if errorMessage}
          <div class="alert-error rounded-lg px-3 py-2" role="alert">{errorMessage}</div>
        {/if}
      </div>
      <div class="flex justify-end gap-3 border-t border-[var(--ellmgate-border)] px-6 py-4">
        <button type="button" class="btn-secondary" onclick={close}>Cancel</button>
        <button type="submit" class="btn-destructive" disabled={busy}>
          {busy ? wording.busy : wording.action}
        </button>
      </div>
    </form>
  </div>
{/if}
