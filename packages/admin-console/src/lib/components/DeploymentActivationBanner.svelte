<script lang="ts">
  import { Lock } from "@lucide/svelte"

  let {
    licenseActivated,
  }: {
    licenseActivated: boolean
  } = $props()

  const unactivated = $derived(!licenseActivated)
</script>

{#if unactivated}
  <div
    class="mx-6 mt-2 flex flex-col gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between dark:border-amber-600/40 dark:bg-amber-900/20"
  >
    <div class="flex items-start gap-2 text-sm text-amber-900 dark:text-amber-100">
      <Lock class="mt-0.5 h-4 w-4 shrink-0" />
      <span>
        This deployment is not activated. Agents, the gateway, and the console assistant stay disabled until you
        activate a Community (free) or Enterprise licence.
      </span>
    </div>
    <a href="/license#license-activation" class="btn-primary shrink-0">Activate licence</a>
  </div>
{/if}
