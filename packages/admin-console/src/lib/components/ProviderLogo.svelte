<script lang="ts">
  import { ShieldCheck } from "@lucide/svelte"
  import { siGoogle, siOkta, siAuth0, siKeycloak, siOpenid } from "simple-icons"

  let { provider, class: className = "" }: { provider: string; class?: string } = $props()

  const GLYPHS: Record<string, { path: string; title: string }> = {
    google: { path: siGoogle.path, title: siGoogle.title },
    okta: { path: siOkta.path, title: siOkta.title },
    auth0: { path: siAuth0.path, title: siAuth0.title },
    keycloak: { path: siKeycloak.path, title: siKeycloak.title },
    oidc: { path: siOpenid.path, title: siOpenid.title },
  }

  const glyph = $derived(GLYPHS[provider])
</script>

{#if provider === "entra"}
  <ShieldCheck class={className} role="img" aria-label="Microsoft Entra ID" />
{:else if glyph}
  <svg class={className} viewBox="0 0 24 24" role="img" aria-label={glyph.title} fill="currentColor" xmlns="http://www.w3.org/2000/svg">
    <path d={glyph.path} />
  </svg>
{/if}
