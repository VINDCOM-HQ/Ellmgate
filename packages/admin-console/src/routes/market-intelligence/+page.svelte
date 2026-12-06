<script lang="ts">
  import { page } from "$app/state"
  import PageHeader from "#lib/components/PageHeader.svelte"
  import MarketIntelligencePanel from "#lib/components/MarketIntelligencePanel.svelte"
</script>

<svelte:head>
  <title>Market Intelligence - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <PageHeader
    title="Market Intelligence"
    description="Live LLM pricing, API endpoint rates, and benchmark rankings from Price Per Token."
  />
  <MarketIntelligencePanel />
</div>
