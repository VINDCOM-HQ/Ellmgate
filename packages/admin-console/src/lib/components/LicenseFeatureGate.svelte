<script lang="ts">
  import { Building2, Lock } from "@lucide/svelte"
  import type { FeatureAccess } from "@vindcom/platform-core/schemas/license-access"
  import { featureAccessMessage } from "@vindcom/platform-core/schemas/license-access"
  import {
    isFeatureLicensed,
    licenseActivationCtaLabel,
    licenseActivationHref,
  } from "#lib/license-feature-ui.ts"

  let {
    access,
    featureLabel,
    compact = false,
    children,
  }: {
    access: FeatureAccess
    featureLabel: string
    compact?: boolean
    children?: import("svelte").Snippet
  } = $props()

  const locked = $derived(!isFeatureLicensed(access))
  const message = $derived(featureAccessMessage(access))
  const ctaLabel = $derived(licenseActivationCtaLabel(access))
  const ctaHref = $derived(licenseActivationHref(access))
</script>

{#if locked}
  {#if compact}
    <div class="rounded-lg border border-amber-200 bg-amber-50 p-4 dark:border-amber-700/50 dark:bg-amber-900/20">
      <div class="flex flex-col gap-3">
        <div class="flex items-start gap-2 text-sm text-amber-900 dark:text-amber-100">
          <Lock class="mt-0.5 h-4 w-4 shrink-0" />
          <div class="space-y-1">
            <p class="font-medium">{featureLabel}</p>
            {#if message}
              <p>{message}</p>
            {/if}
          </div>
        </div>
        <a href={ctaHref} class="btn-primary w-fit">{ctaLabel}</a>
      </div>
    </div>
  {:else}
    <div class="mx-auto flex max-w-lg flex-col items-center py-16">
      <div class="card w-full space-y-5 p-8 text-center">
        <div
          class="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--ellmgate-accent)_14%,transparent)]"
        >
          <Lock class="h-6 w-6 text-[var(--ellmgate-accent)]" />
        </div>
        <div class="space-y-2">
          <h2 class="text-lg font-semibold text-[var(--ellmgate-text)]">{featureLabel}</h2>
          {#if message}
            <p class="text-sm text-[var(--ellmgate-text-secondary)]">{message}</p>
          {/if}
          <p class="text-sm text-[var(--ellmgate-text-secondary)]">
            Activate your license on the License page to unlock this feature.
          </p>
        </div>
        <a href={ctaHref} class="btn-primary inline-flex items-center gap-2">
          <Building2 class="h-4 w-4" />
          {ctaLabel}
        </a>
      </div>
    </div>
  {/if}
{:else if children}
  {@render children()}
{/if}
