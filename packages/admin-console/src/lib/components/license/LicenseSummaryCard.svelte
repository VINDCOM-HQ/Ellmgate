<script lang="ts">
  import { Check, Clock } from "@lucide/svelte"
  import type { License } from "@vindcom/platform-core/schemas/license"
  import type { FeatureAccess } from "@vindcom/platform-core/schemas/license-access"
  import {
    enabledFeatureLabels,
    expiryLabel,
    expiryWarning,
    hasStoredLicence,
    licenseStanding,
    type LicenseSummaryInput,
  } from "#lib/license-summary.ts"

  type SummaryLicense = LicenseSummaryInput & {
    readonly lastCheckAt: string | null
    readonly licensedTo?: string | null
    readonly featureCatalog?: ReadonlyArray<{ key: License.FeatureFlagKey; label: string; minTier: string }>
    readonly featureAccess?: Partial<Record<License.FeatureFlagKey, FeatureAccess>>
  }

  let { license }: { license: SummaryLicense } = $props()

  const standing = $derived(licenseStanding(license))
  const stored = $derived(hasStoredLicence(license))
  const warning = $derived(expiryWarning(license, Date.now()))
  const enabled = $derived(enabledFeatureLabels(license.featureCatalog ?? [], license.featureAccess ?? {}))
  const attention = $derived(standing.tone === "amber" || standing.tone === "red")
  const lastCheck = $derived(license.lastCheckAt ? new Date(license.lastCheckAt).toLocaleString() : "Never")
</script>

<section class="card license-summary" data-tone={standing.tone} aria-labelledby="license-summary-edition">
  <div class="grid gap-6 p-6 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-start lg:gap-10">
    <div class="min-w-0">
      <p class="micro-label">Edition</p>
      <div class="mt-1 flex flex-wrap items-center gap-3">
        <h2 id="license-summary-edition" class="font-display text-2xl font-semibold text-[var(--ellmgate-text)]">
          {standing.edition}
        </h2>
        {#if standing.statusLabel}
          <span class="badge badge-{standing.tone} gap-1.5">
            <span class="status-dot" data-tone={standing.tone} aria-hidden="true"></span>
            {standing.statusLabel}
          </span>
        {/if}
      </div>
      {#if attention}
        <p class="alert mt-3 {standing.tone === 'red' ? 'alert-error' : 'alert-warning'}">{standing.summary}</p>
      {:else}
        <p class="mt-2 text-sm text-[var(--ellmgate-text-secondary)]">{standing.summary}</p>
      {/if}
      {#if warning}
        <p class="mt-2 flex items-center gap-2 text-sm text-[var(--ellmgate-text)]">
          <Clock class="h-4 w-4 shrink-0 text-[var(--ellmgate-warning)]" aria-hidden="true" />
          {warning}
        </p>
      {/if}
    </div>

    <dl class="grid grid-cols-1 gap-x-8 gap-y-4 text-sm sm:grid-cols-[minmax(0,14rem)_auto_auto]">
      <div class="min-w-0">
        <dt class="micro-label">Licensed to</dt>
        <dd class="mt-1 truncate text-[var(--ellmgate-text)]" title={license.licensedTo ?? undefined}>
          {stored && license.licensedTo ? license.licensedTo : "—"}
        </dd>
      </div>
      <div>
        <dt class="micro-label">Expires</dt>
        <dd class="mt-1 whitespace-nowrap tabular-nums text-[var(--ellmgate-text)]">{expiryLabel(license)}</dd>
      </div>
      <div>
        <dt class="micro-label">Last checked</dt>
        <dd class="mt-1 whitespace-nowrap tabular-nums text-[var(--ellmgate-text)]">{lastCheck}</dd>
      </div>
    </dl>
  </div>

  <div class="flex flex-wrap items-baseline gap-x-4 gap-y-2 border-t border-[var(--ellmgate-border)] px-6 py-4">
    <h3 class="micro-label shrink-0">Enabled features</h3>
    {#if enabled.length === 0}
      <p class="text-sm text-[var(--ellmgate-text-secondary)]">None yet.</p>
    {:else}
      <ul class="flex flex-wrap gap-x-4 gap-y-1.5" aria-label="Enabled features">
        {#each enabled as label (label)}
          <li class="flex items-center gap-1.5 text-sm text-[var(--ellmgate-text)]">
            <Check class="h-3.5 w-3.5 shrink-0 text-[var(--ellmgate-primary)]" strokeWidth={2.5} aria-hidden="true" />
            {label}
          </li>
        {/each}
      </ul>
    {/if}
  </div>
</section>

<style>
  .license-summary {
    position: relative;
    overflow: hidden;
  }

  .license-summary::before {
    content: "";
    position: absolute;
    inset-block: 0;
    inset-inline-start: 0;
    width: 3px;
    background: color-mix(in srgb, var(--ellmgate-text-secondary) 40%, transparent);
  }

  .license-summary[data-tone="green"]::before {
    background: var(--ellmgate-success);
  }

  .license-summary[data-tone="amber"]::before {
    background: var(--ellmgate-warning);
  }

  .license-summary[data-tone="red"]::before {
    background: var(--ellmgate-error);
  }

  .micro-label {
    font-size: 0.75rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--ellmgate-text-secondary);
  }
</style>
