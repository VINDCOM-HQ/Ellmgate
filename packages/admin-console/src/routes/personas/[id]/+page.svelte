<script lang="ts">
  import PersonaConfiguration from "../PersonaConfiguration.svelte"
  import PersonaActivityPanel from "../PersonaActivityPanel.svelte"
  import { page } from "$app/state"
  let { data } = $props()
</script>
{#key page.url.pathname}
  <PersonaConfiguration personaId={page.params.id} enterpriseToolCategories={data.enterpriseToolCategories} options={data.options} />
  {#if data.activity}
    <PersonaActivityPanel name={data.activity.name} usage={data.activity.usage} triggers={data.activity.triggers} />
  {/if}
{/key}
