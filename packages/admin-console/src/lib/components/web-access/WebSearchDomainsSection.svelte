<script lang="ts">
  import DomainListEditor from "./DomainListEditor.svelte"
  import WebCategoriesCard from "./WebCategoriesCard.svelte"
  import type { WebSearchPolicyForm } from "./web-search-policy-form"

  let {
    config,
    onchange,
  }: {
    config: WebSearchPolicyForm
    onchange: (next: WebSearchPolicyForm) => void
  } = $props()

  const allowlist = $derived(config.mode === "allowlist")
</script>

<div class="space-y-6">
  {#if !config.enabled}
    <div class="card p-6" data-testid="domains-policy-off">
      <p class="text-sm text-[var(--ellmgate-text-secondary)]">
        The policy is off, so no domain lists apply. Turn it on under Rules to block or allow sites.
      </p>
    </div>
  {:else}
    {#if !allowlist}
      <WebCategoriesCard
        selected={config.blockedCategories}
        onchange={(blockedCategories) => onchange({ ...config, blockedCategories })}
      />

      <DomainListEditor
        id="blocked-domains"
        title="Custom blocked domains"
        description="Subdomains are included: example.com also blocks docs.example.com."
        placeholder="example.com"
        domains={config.blockedDomains}
        tone="blocked"
        emptyText="No custom blocked domains."
        onchange={(blockedDomains) => onchange({ ...config, blockedDomains })}
      />
    {/if}

    <DomainListEditor
      id="allowed-domains"
      title={allowlist ? "Allowed domains" : "Allowed domains (exceptions)"}
      description={allowlist
        ? "Only these sites can be reached. Everything else is blocked."
        : "Always allowed, even when a category or custom rule would block them."}
      placeholder="docs.example.com"
      domains={config.allowedDomains}
      tone="allowed"
      emptyText={allowlist ? "No allowed domains yet, so every site is blocked." : "No exceptions."}
      onchange={(allowedDomains) => onchange({ ...config, allowedDomains })}
    />
  {/if}
</div>
