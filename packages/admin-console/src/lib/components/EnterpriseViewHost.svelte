<script lang="ts" generics="P extends Record<string, unknown>">
  import type { Component } from "svelte"
  import type { FeatureAccess } from "@vindcom/platform-core/schemas/license-access"
  import EnterpriseRequired from "#lib/components/EnterpriseRequired.svelte"

  let {
    view,
    props,
    featureLabel,
    access = "available",
  }: {
    view: Component<P> | null
    props: P
    featureLabel: string
    access?: FeatureAccess
  } = $props()

  const View = $derived(access === "available" ? view : null)
</script>

{#if View}
  <View {...props} />
{:else}
  <EnterpriseRequired variant={access === "available" ? "edition" : "licence"} {featureLabel} {access} />
{/if}
