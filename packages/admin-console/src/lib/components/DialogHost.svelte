<script lang="ts">
  import { tick } from "svelte"
  import { getActiveDialog, settleConfirm, settlePrompt } from "#lib/dialogs.svelte.ts"

  const dialog = $derived(getActiveDialog())

  let promptValue = $state("")
  let panel = $state<HTMLDivElement | null>(null)
  let restoreFocusTo: HTMLElement | null = null

  $effect(() => {
    const current = dialog
    if (!current) return
    promptValue = current.kind === "prompt" ? current.initialValue : ""
    restoreFocusTo = document.activeElement instanceof HTMLElement ? document.activeElement : null
    void focusInitial()
    return () => {
      restoreFocusTo?.focus?.()
    }
  })

  async function focusInitial(): Promise<void> {
    await tick()
    panel?.querySelector<HTMLElement>("[data-autofocus]")?.focus()
  }

  function cancel(): void {
    if (!dialog) return
    if (dialog.kind === "confirm") settleConfirm(false)
    else settlePrompt(null)
  }

  function accept(): void {
    if (!dialog) return
    if (dialog.kind === "confirm") settleConfirm(true)
    else settlePrompt(promptValue)
  }

  function onKeydown(event: KeyboardEvent): void {
    if (!dialog) return
    if (event.key === "Escape") {
      event.preventDefault()
      cancel()
      return
    }
    if (event.key === "Tab") trapTab(event)
  }

  function trapTab(event: KeyboardEvent): void {
    if (!panel) return
    const focusables = panel.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )
    if (focusables.length === 0) return
    const first = focusables[0]
    const last = focusables[focusables.length - 1]
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }
</script>

{#if dialog}
  <div
    class="fixed inset-0 z-[60] flex items-center justify-center p-4"
    role="presentation"
    onkeydown={onKeydown}
  >
    <button
      type="button"
      class="absolute inset-0 z-0 bg-black/50 backdrop-blur-[4px]"
      aria-label="Cancel"
      tabindex="-1"
      onclick={cancel}
    ></button>
    <div
      bind:this={panel}
      class="relative z-10 w-full max-w-md card p-6 space-y-4 shadow-xl animate-scale-in"
      role="dialog"
      aria-modal="true"
      aria-labelledby="app-dialog-title"
      aria-describedby="app-dialog-message"
    >
      <h2 id="app-dialog-title" class="text-lg font-semibold" style="color:var(--ellmgate-text)">
        {dialog.title}
      </h2>
      <p id="app-dialog-message" class="text-sm" style="color:var(--ellmgate-text-secondary)">
        {dialog.message}
      </p>
      {#if dialog.kind === "prompt"}
        <input
          class="input-field"
          data-autofocus
          bind:value={promptValue}
          placeholder={dialog.placeholder}
          onkeydown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault()
              accept()
            }
          }}
        />
      {/if}
      <div class="flex items-center justify-end gap-3 pt-2">
        <button type="button" class="btn-ghost" onclick={cancel}>{dialog.cancelLabel}</button>
        {#if dialog.kind === "confirm" && dialog.variant === "danger"}
          <button type="button" class="btn-destructive" data-autofocus onclick={accept}>
            {dialog.confirmLabel}
          </button>
        {:else}
          <button
            type="button"
            class="btn-primary"
            data-autofocus={dialog.kind === "confirm" ? "" : undefined}
            onclick={accept}
          >
            {dialog.confirmLabel}
          </button>
        {/if}
      </div>
    </div>
  </div>
{/if}
