<script lang="ts">
  import { page } from "$app/state"
  import { ArrowLeft, Check, CircleHelp } from "@lucide/svelte"
  import PageHeader from "#lib/components/PageHeader.svelte"
  import type { License } from "@vindcom/platform-core/schemas/license"
  import {
    communityColumnNote,
    formatPricingTierLabel,
    isFeatureIncludedInPricingColumn,
    type PricingEditionId,
  } from "@vindcom/platform-core/pricing/ellmgate-pricing"

  let { data } = $props()

  const pricing = $derived(data.pricing)
  const pricingColumns: PricingEditionId[] = ["community", "enterprise"]

  function columnIncluded(minTier: string, column: PricingEditionId): boolean {
    if (minTier !== "community" && minTier !== "enterprise") {
      return false
    }
    return isFeatureIncludedInPricingColumn(minTier, column)
  }

  function columnNote(feature: License.FeatureFlagKey, column: PricingEditionId): string | null {
    return column === "community" ? communityColumnNote(feature) : null
  }

  function editionCardClass(featured: boolean | undefined): string {
    if (featured) {
      return "border-[color-mix(in_srgb,var(--ellmgate-accent)_45%,transparent)] ring-1 ring-[color-mix(in_srgb,var(--ellmgate-accent)_25%,transparent)]"
    }
    return "border-[var(--ellmgate-border)]"
  }

  function isExternalHref(href: string): boolean {
    return href.startsWith("mailto:") || href.startsWith("http")
  }
</script>

<svelte:head>
  <title>Pricing - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="mx-auto max-w-5xl space-y-8">
  <PageHeader title="Pricing" description={pricing.tagline}>
    {#snippet actions()}
      <a href="/license" class="btn-ghost inline-flex items-center gap-2">
        <ArrowLeft class="h-4 w-4" />
        Back to license
      </a>
    {/snippet}
  </PageHeader>

  <div class="grid gap-6 lg:grid-cols-2">
    {#each pricing.editions as edition (edition.id)}
      <div class="card flex flex-col border p-6 {editionCardClass(edition.featured)}">
        {#if edition.featured}
          <span class="mb-3 inline-flex w-fit rounded-full bg-[color-mix(in_srgb,var(--ellmgate-accent)_14%,transparent)] px-2.5 py-0.5 text-xs font-semibold text-[var(--ellmgate-accent)]">
            Recommended
          </span>
        {/if}

        <h2 class="text-xl font-semibold text-[var(--ellmgate-text)]">{edition.name}</h2>

        <div class="mt-3 flex items-baseline gap-1.5">
          <span class="text-3xl font-bold text-[var(--ellmgate-text)]">{edition.priceLabel}</span>
          <span class="text-sm text-[var(--ellmgate-text-secondary)]">{edition.priceDetail}</span>
        </div>

        <p class="mt-3 text-sm leading-relaxed text-[var(--ellmgate-text-secondary)]">{edition.summary}</p>

        <ul class="mt-5 flex-1 space-y-2.5">
          {#each edition.highlights as highlight (highlight)}
            <li class="flex items-start gap-2.5 text-sm text-[var(--ellmgate-text)]">
              <Check class="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span>{highlight}</span>
            </li>
          {/each}
        </ul>

        <div class="mt-6">
          {#if isExternalHref(edition.ctaHref)}
            <a
              href={edition.ctaHref}
              class={edition.featured ? "btn-primary w-full justify-center" : "btn-secondary w-full justify-center"}
              target={edition.ctaHref.startsWith("http") ? "_blank" : undefined}
              rel={edition.ctaHref.startsWith("http") ? "noopener noreferrer" : undefined}
            >
              {edition.ctaLabel}
            </a>
          {:else}
            <a
              href={edition.ctaHref}
              class={edition.featured ? "btn-primary w-full justify-center" : "btn-secondary w-full justify-center"}
            >
              {edition.ctaLabel}
            </a>
          {/if}
        </div>
      </div>
    {/each}
  </div>

  <div class="card p-6 space-y-4">
    <div class="flex items-center gap-2">
      <CircleHelp class="h-5 w-5 text-[var(--ellmgate-text-secondary)]" />
      <h2 class="text-lg font-medium text-[var(--ellmgate-text)]">Feature comparison</h2>
    </div>
    <p class="text-sm text-[var(--ellmgate-text-secondary)]">
      Enterprise capabilities remain visible in the console and unlock when you activate the matching edition.
    </p>
    <div class="overflow-x-auto rounded-lg border border-[var(--ellmgate-border)]">
      <table class="data-table">
        <thead>
          <tr>
            <th>Feature</th>
            {#each pricingColumns as column (column)}
              <th class="text-center">{formatPricingTierLabel(column)}</th>
            {/each}
          </tr>
        </thead>
        <tbody>
          {#each pricing.communityBaseline as entry (entry.label)}
            <tr>
              <td>
                <div class="font-medium text-[var(--ellmgate-text)]">{entry.label}</div>
                <div class="text-xs text-[var(--ellmgate-text-secondary)]">{entry.description}</div>
              </td>
              {#each pricingColumns as column (column)}
                <td class="text-center">
                  <Check class="mx-auto h-4 w-4 text-[var(--ellmgate-success)]" aria-label="Included" />
                </td>
              {/each}
            </tr>
          {/each}
          {#each pricing.featureCatalog as entry (entry.key)}
            <tr>
              <td>
                <div class="font-medium text-[var(--ellmgate-text)]">{entry.label}</div>
                <div class="text-xs text-[var(--ellmgate-text-secondary)]">{entry.description}</div>
              </td>
              {#each pricingColumns as column (column)}
                <td class="text-center">
                  {#if columnIncluded(entry.minTier, column)}
                    <Check class="mx-auto h-4 w-4 text-[var(--ellmgate-success)]" aria-label="Included" />
                  {:else if columnNote(entry.key, column)}
                    <span class="text-xs text-[var(--ellmgate-text)]">{columnNote(entry.key, column)}</span>
                  {:else}
                    <span class="text-[var(--ellmgate-text-secondary)]" aria-hidden="true">—</span>
                    <span class="sr-only">Not included</span>
                  {/if}
                </td>
              {/each}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  </div>

  <div class="card p-6 space-y-4">
    <h2 class="text-lg font-medium text-[var(--ellmgate-text)]">Frequently asked questions</h2>
    <dl class="space-y-4">
      {#each pricing.faq as entry (entry.question)}
        <div>
          <dt class="font-medium text-[var(--ellmgate-text)]">{entry.question}</dt>
          <dd class="mt-1 text-sm leading-relaxed text-[var(--ellmgate-text-secondary)]">{entry.answer}</dd>
        </div>
      {/each}
    </dl>
  </div>

  <p class="text-center text-sm text-[var(--ellmgate-text-secondary)]">{pricing.footnote}</p>
</div>
