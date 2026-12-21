<script lang="ts">
  import { Lock } from "@lucide/svelte"
  import type { FeatureAccess } from "@vindcom/platform-core/schemas/license-access"

  let {
    access,
    featureLabel = "This feature",
  }: {
    access: FeatureAccess
    featureLabel?: string
  } = $props()

  const message = $derived.by(() => {
    if (access === "needs_community") {
      return `${featureLabel} requires a Community or Enterprise license.`
    }
    if (access === "needs_enterprise") {
      return `${featureLabel} requires an Enterprise license.`
    }
    if (access === "unavailable") {
      return "License verification is stale or unavailable. Renew activation on the License page."
    }
    return null
  })

  const ctaLabel = $derived.by(() => {
    if (access === "needs_community") return "Activate Community"
    if (access === "needs_enterprise") return "Activate Enterprise"
    if (access === "unavailable") return "Review license"
    return null
  })

  const ctaHref = $derived.by(() => {
    if (access === "unavailable") return "/license"
    return "/license#license-activation"
  })
</script>

{#if message}
  <div class="alert alert-warning flex-wrap sm:items-center">
    <Lock class="mt-0.5 h-4 w-4 shrink-0 sm:mt-0" aria-hidden="true" />
    <p class="min-w-[16rem] flex-1">{message}</p>
    {#if ctaLabel}
      <a href={ctaHref} class="btn-primary shrink-0">{ctaLabel}</a>
    {/if}
  </div>
{/if}
