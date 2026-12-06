<script lang="ts">
  import type { Snippet } from "svelte"
  import { X } from "@lucide/svelte"
  import { fade } from "svelte/transition"
  import { cubicOut } from "svelte/easing"
  import { cn } from "#lib/utils.ts"

  const SHEET_TRAVEL_PX = 8
  const SHEET_DURATION_MS = 200

  function prefersReducedMotion(): boolean {
    return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches
  }

  function sheetEnter(node: HTMLElement, { duration = SHEET_DURATION_MS } = {}) {
    const reduced = prefersReducedMotion()
    const travel = reduced ? 0 : SHEET_TRAVEL_PX
    return {
      duration: reduced ? 0 : duration,
      easing: cubicOut,
      css: (t: number) => `transform: translateY(${(1 - t) * travel}px); opacity: ${t}`,
    }
  }

  let {
    open = $bindable(false),
    title = "",
    description = "",
    width = "md" as "sm" | "md" | "lg" | "xl" | "2xl" | "3xl",
    onDismiss,
    content,
    footer,
  }: {
    open?: boolean
    title?: string
    description?: string
    width?: "sm" | "md" | "lg" | "xl" | "2xl" | "3xl"
    onDismiss?: () => void
    content?: Snippet
    footer?: Snippet
  } = $props()

  const widthClasses: Record<string, string> = {
    sm: "max-w-sm",
    md: "max-w-md",
    lg: "max-w-lg",
    xl: "max-w-xl",
    "2xl": "max-w-2xl",
    "3xl": "max-w-3xl",
  }

  let panelEl: HTMLElement | undefined = $state()

  function close() {
    if (!open) return
    open = false
    onDismiss?.()
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") close()
  }

  function handleBackdropClick() {
    close()
  }

  $effect(() => {
    if (open && panelEl) {
      const firstFocusable = panelEl.querySelector<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      )
      firstFocusable?.focus()
    }
  })

  $effect(() => {
    if (open) {
      document.body.style.overflow = "hidden"
    } else {
      document.body.style.overflow = ""
    }
    return () => {
      document.body.style.overflow = ""
    }
  })
</script>

<svelte:window onkeydown={open ? handleKeydown : undefined} />

{#if open}
  <div
    class="overlay-backdrop"
    transition:fade={{ duration: SHEET_DURATION_MS, easing: cubicOut }}
    onclick={handleBackdropClick}
    role="presentation"
  ></div>

  <div
    bind:this={panelEl}
    role="dialog"
    aria-modal="true"
    aria-labelledby={title ? "sheet-title" : undefined}
    aria-describedby={description ? "sheet-description" : undefined}
    transition:sheetEnter={{ duration: SHEET_DURATION_MS }}
    class={cn(
      "fixed right-0 top-0 bottom-0 z-50 m-[var(--app-inset)] flex flex-col overflow-hidden",
      "w-[calc(100vw_-_2_*_var(--app-inset))]",
      "bg-[var(--ellmgate-surface)] border border-[var(--ellmgate-border)]",
      "rounded-[var(--app-panel-radius)] shadow-2xl",
      widthClasses[width],
    )}
  >
    <div class="flex items-start justify-between gap-4 px-6 py-5 border-b border-[var(--ellmgate-border)]">
      <div class="min-w-0">
        {#if title}
          <h2 id="sheet-title" class="text-lg font-semibold text-[var(--ellmgate-text)]">
            {title}
          </h2>
        {/if}
        {#if description}
          <p id="sheet-description" class="text-sm text-[var(--ellmgate-text-secondary)] mt-1">
            {description}
          </p>
        {/if}
      </div>
      <button
        class="btn-ghost p-1.5 -mr-1.5 -mt-0.5 rounded-md"
        onclick={close}
        aria-label="Close"
      >
        <X class="h-5 w-5" />
      </button>
    </div>

    <div class="flex-1 overflow-y-auto">
      {#if content}
        {@render content()}
      {/if}
    </div>

    {#if footer}
      <div class="border-t border-[var(--ellmgate-border)]">
        {@render footer()}
      </div>
    {/if}
  </div>
{/if}
