<script lang="ts">
  import type { Snippet } from "svelte"

  let {
    open = $bindable(false),
    title = "Confirm Action",
    message = "Are you sure?",
    confirmLabel = "Confirm",
    cancelLabel = "Cancel",
    variant = "danger" as "danger" | "neutral",
    onconfirm,
    oncancel,
    details,
  }: {
    open?: boolean
    title?: string
    message?: string
    confirmLabel?: string
    cancelLabel?: string
    variant?: "danger" | "neutral"
    onconfirm?: () => void
    oncancel?: () => void
    details?: Snippet
  } = $props()

  function handleConfirm() {
    onconfirm?.()
    open = false
  }

  function handleCancel() {
    oncancel?.()
    open = false
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") handleCancel()
  }
</script>

{#if open}
  <div
    class="fixed inset-0 z-50 flex items-center justify-center p-4"
    role="dialog"
    tabindex="-1"
    aria-modal="true"
    aria-labelledby="confirm-dialog-title"
    aria-describedby="confirm-dialog-message"
    onkeydown={handleKeydown}
  >
    <button
      type="button"
      class="absolute inset-0 z-0 bg-black/40 backdrop-blur-sm border-none cursor-default"
      onclick={handleCancel}
      tabindex="-1"
      aria-label="Close dialog"
    ></button>

    <div class="relative z-10 w-full max-w-md card p-6 space-y-4 shadow-xl">
      <h2 id="confirm-dialog-title" class="text-lg font-semibold text-[var(--ellmgate-text)]">{title}</h2>
      <p id="confirm-dialog-message" class="text-sm text-[var(--ellmgate-text-secondary)]">{message}</p>
      {#if details}
        {@render details()}
      {/if}
      <div class="flex items-center justify-end gap-3 pt-2">
        <button type="button" class="btn-ghost" onclick={handleCancel}>{cancelLabel}</button>
        <button
          type="button"
          class={variant === "danger" ? "btn-destructive" : "btn-primary"}
          onclick={handleConfirm}
        >
          {confirmLabel}
        </button>
      </div>
    </div>
  </div>
{/if}
