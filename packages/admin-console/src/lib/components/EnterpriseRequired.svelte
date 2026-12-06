<script lang="ts">
  import { Building2 } from "@lucide/svelte"
  import type { FeatureAccess } from "@vindcom/platform-core/schemas/license-access"
  import LicenseFeatureGate from "#lib/components/LicenseFeatureGate.svelte"
  import { ENTERPRISE_EDITION_MESSAGE, ENTERPRISE_EDITION_TITLE } from "#lib/enterprise-ui/edition-copy.ts"

  let {
    variant,
    featureLabel,
    access = "needs_enterprise",
  }: {
    variant: "edition" | "licence"
    featureLabel: string
    access?: FeatureAccess
  } = $props()

  const lockedAccess = $derived<FeatureAccess>(access === "available" ? "needs_enterprise" : access)
</script>

<div data-testid="enterprise-required" data-variant={variant}>
  {#if variant === "licence"}
    <LicenseFeatureGate access={lockedAccess} {featureLabel} />
  {:else}
    <div class="mx-auto flex max-w-lg flex-col items-center py-16">
      <div class="card w-full space-y-5 p-8 text-center">
        <div
          class="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--ellmgate-accent)_14%,transparent)]"
        >
          <Building2 class="h-6 w-6 text-[var(--ellmgate-accent)]" />
        </div>
        <div class="space-y-2">
          <p class="text-xs font-medium uppercase tracking-wide text-[var(--ellmgate-text-secondary)]">
            {ENTERPRISE_EDITION_TITLE}
          </p>
          <h2 class="text-lg font-semibold text-[var(--ellmgate-text)]">{featureLabel}</h2>
          <p class="text-sm text-[var(--ellmgate-text-secondary)]">{ENTERPRISE_EDITION_MESSAGE}</p>
        </div>
        <a href="/license" class="btn-secondary inline-flex items-center gap-2">Review license</a>
      </div>
    </div>
  {/if}
</div>
