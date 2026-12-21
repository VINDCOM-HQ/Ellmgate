<script lang="ts">
  import { getToasts, removeToast } from "#lib/stores/toast.svelte.ts"
  import { CheckCircle, XCircle, AlertTriangle, Info, X } from "@lucide/svelte"

  const toasts = $derived(getToasts())

  const typeConfig = {
    success: {
      icon: CheckCircle,
      tone: "alert-success",
      iconColor: "text-[var(--ellmgate-success)]",
    },
    error: {
      icon: XCircle,
      tone: "alert-error",
      iconColor: "text-[var(--ellmgate-error)]",
    },
    warning: {
      icon: AlertTriangle,
      tone: "alert-warning",
      iconColor: "text-[var(--ellmgate-warning)]",
    },
    info: {
      icon: Info,
      tone: "alert-info",
      iconColor: "text-[var(--ellmgate-info)]",
    },
  } as const
</script>

{#if toasts.length > 0}
  <div class="fixed bottom-4 right-4 z-[9999] flex flex-col gap-2 max-w-sm" role="status" aria-live="polite">
    {#each toasts as toast (toast.id)}
      {@const config = typeConfig[toast.type] || typeConfig.info}
      {@const ToastIcon = config.icon}
      <div class="alert {config.tone} shadow-lg animate-slide-in-right">
        <span class="shrink-0 mt-0.5 {config.iconColor}">
          <ToastIcon class="h-4 w-4" aria-hidden="true" />
        </span>
        <span class="flex-1 text-[var(--ellmgate-text)]">{toast.message}</span>
        <button
          class="shrink-0 mt-0.5 text-[var(--ellmgate-text)] opacity-40 hover:opacity-100 focus-visible:opacity-100 transition-opacity"
          onclick={() => removeToast(toast.id)}
          aria-label="Dismiss notification"
        >
          <X class="h-4 w-4" />
        </button>
      </div>
    {/each}
  </div>
{/if}
