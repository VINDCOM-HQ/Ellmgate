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
  <div class="alert alert-warning mx-6 mt-2 flex-wrap sm:items-center">
    <Lock class="mt-0.5 h-4 w-4 shrink-0 sm:mt-0" aria-hidden="true" />
    <p class="min-w-[16rem] flex-1">
      This deployment is not activated. Agents, the gateway, and the console assistant stay disabled until you
      activate a Community (free) or Enterprise licence.
    </p>
    <a href="/license#license-activation" class="btn-primary shrink-0">Activate licence</a>
  </div>
{/if}
