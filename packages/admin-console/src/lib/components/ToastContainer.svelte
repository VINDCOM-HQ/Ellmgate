<script lang="ts">
  import { getToasts, removeToast } from "#lib/stores/toast.svelte.ts"
  import { CheckCircle, XCircle, AlertTriangle, Info, X } from "@lucide/svelte"

  const toasts = $derived(getToasts())

  const typeConfig = {
    success: {
      icon: CheckCircle,
      bg: "bg-emerald-50/95 dark:bg-emerald-950/90 border-emerald-200 dark:border-emerald-800/50",
      text: "text-emerald-800 dark:text-emerald-200",
      iconColor: "text-emerald-500",
    },
    error: {
      icon: XCircle,
      bg: "bg-red-50/95 dark:bg-red-950/90 border-red-200 dark:border-red-800/50",
      text: "text-red-800 dark:text-red-200",
      iconColor: "text-red-500",
    },
    warning: {
      icon: AlertTriangle,
      bg: "bg-amber-50/95 dark:bg-amber-950/90 border-amber-200 dark:border-amber-800/50",
      text: "text-amber-800 dark:text-amber-200",
      iconColor: "text-amber-500",
    },
    info: {
      icon: Info,
      bg: "bg-blue-50/95 dark:bg-blue-950/90 border-blue-200 dark:border-blue-800/50",
      text: "text-blue-800 dark:text-blue-200",
      iconColor: "text-blue-500",
    },
  } as const
</script>

{#if toasts.length > 0}
  <div class="fixed bottom-4 right-4 z-[9999] flex flex-col gap-2 max-w-sm" role="status" aria-live="polite">
    {#each toasts as toast (toast.id)}
      {@const config = typeConfig[toast.type] || typeConfig.info}
      {@const ToastIcon = config.icon}
      <div class="flex items-start gap-3 rounded-xl border px-4 py-3 shadow-lg backdrop-blur-sm text-sm {config.bg} animate-slide-in-right">
        <span class="shrink-0 mt-0.5 {config.iconColor}">
          <ToastIcon class="h-4 w-4" />
        </span>
        <span class="flex-1 {config.text}">{toast.message}</span>
        <button
          class="shrink-0 mt-0.5 opacity-40 hover:opacity-100 transition-opacity"
          onclick={() => removeToast(toast.id)}
          aria-label="Dismiss notification"
        >
          <X class="h-4 w-4" />
        </button>
      </div>
    {/each}
  </div>
{/if}
